// @vitest-environment node
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Keypair, Networks } from '@stellar/stellar-sdk';
import { afterEach, describe, expect, it } from 'vitest';

import {
  buildFixtureBundle,
  buildFixtures,
  fixtureId,
  FixtureError,
  verifyFixtures,
  writeFixtures,
} from '../../../tests/payment-pacts/fixtures.js';
import { ROLE_PUBLIC_KEYS, ROLE_NAMES } from '../../../tests/payment-pacts/roles.js';
import { CommitmentStatus } from '../src/types.js';

const cli = fileURLToPath(new URL('../../../tests/payment-pacts/cli.js', import.meta.url));
const committedFixtures = fileURLToPath(
  new URL('../../../tests/payment-pacts/fixtures', import.meta.url),
);

const tempDirectories: string[] = [];

async function makeTempDirectory(label: string): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), `pactum-fixtures-${label}-`));
  tempDirectories.push(directory);
  return directory;
}

afterEach(async () => {
  await Promise.all(
    tempDirectories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

interface Resolution {
  by: string;
  outcome: string;
  at: number;
}

interface HistoryEvent {
  at: number;
  type: string;
  actor: string;
  outcome?: string;
}

interface Pact {
  id: string;
  network: string;
  status: string;
  scenario: string;
  buyer: string;
  seller: string;
  resolver: string;
  asset: { code: string; issuer: string | null };
  amount: string;
  termsDigest: string;
  termsLabel: string;
  createdAt: number;
  dueAt: number;
  attestedAt: number | null;
  disputedAt: number | null;
  disputeWindowEndsAt: number | null;
  resolvedAt: number | null;
  resolution: Resolution | null;
  snapshotAt: number;
  counters: {
    milestoneCount: number;
    milestonesAttested: number;
    lateMilestones: number;
    voteThreshold: number;
  };
  oracle: null;
  schemaId: null;
  attestors: string[];
  history: HistoryEvent[];
}

interface Fixtures {
  schemaVersion: number;
  generator: { name: string; version: string };
  network: string;
  networkPassphrase: string;
  networkFingerprint: string;
  roles: Record<'buyer' | 'seller' | 'resolver', { publicKey: string }>;
  pacts: Pact[];
}

function parseFixtures(text: string): Fixtures {
  return JSON.parse(text) as Fixtures;
}

function assertNoSecretFields(value: unknown, path = '$'): void {
  if (Array.isArray(value)) {
    for (const [index, item] of value.entries()) {
      assertNoSecretFields(item, `${path}[${index}]`);
    }
    return;
  }

  if (value !== null && typeof value === 'object') {
    for (const [key, item] of Object.entries(value)) {
      expect(key.toLowerCase(), `${path}.${key}`).not.toMatch(/secret|seed|private|mnemonic/);
      assertNoSecretFields(item, `${path}.${key}`);
    }
  }
}

function runCli(args: string[]): ReturnType<typeof spawnSync> {
  return spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8' });
}

function deriveRolePublicKey(network: 'testnet' | 'futurenet', role: string): string {
  const passphrase = network === 'testnet' ? Networks.TESTNET : Networks.FUTURENET;
  const fingerprint = createHash('sha256').update(passphrase).digest('hex');
  const seed = createHash('sha256')
    .update(`pactum-fixture-key-v1\0${fingerprint}\0${role}`)
    .digest();
  return Keypair.fromRawEd25519Seed(seed).publicKey();
}

describe('payment-pact fixtures', () => {
  it('builds every supported status plus a resolved-dispute edge case', () => {
    const fixtures = buildFixtures('testnet') as unknown as Fixtures;

    expect(fixtures.pacts).toHaveLength(6);
    expect(new Set(fixtures.pacts.map((pact) => pact.status))).toEqual(
      new Set(['Pending', 'Fulfilled', 'Late', 'Breached', 'Disputed']),
    );
    expect(fixtures.pacts.map((pact) => pact.id)).toEqual([
      'pactum:testnet:pending:0001',
      'pactum:testnet:fulfilled:0002',
      'pactum:testnet:late:0003',
      'pactum:testnet:breached:0004',
      'pactum:testnet:disputed:0005',
      'pactum:testnet:breached:0006',
    ]);
    expect(new Set(fixtures.pacts.map((pact) => pact.id)).size).toBe(fixtures.pacts.length);

    for (const pact of fixtures.pacts) {
      expect(pact.id).toMatch(/^pactum:testnet:[a-z]+:\d{4}$/);
      expect(pact.buyer).toMatch(/^G[A-Z2-7]{55}$/);
      expect(pact.seller).toMatch(/^G[A-Z2-7]{55}$/);
      expect(pact.resolver).toMatch(/^G[A-Z2-7]{55}$/);
      expect(pact.termsDigest).toMatch(/^[0-9a-f]{64}$/);
      expect(pact.amount).toMatch(/^[1-9]\d*$/);
      expect(pact.createdAt).toBeLessThan(pact.dueAt);
      expect(pact.counters.milestoneCount).toBe(1);
      expect(pact.counters.voteThreshold).toBe(0);
      expect(pact.oracle).toBeNull();
      expect(pact.schemaId).toBeNull();
      expect(pact.attestors).toEqual([]);

      if (pact.status === 'Pending') {
        expect(pact.attestedAt).toBeNull();
        expect(pact.counters.milestonesAttested).toBe(0);
      } else {
        expect(pact.attestedAt).not.toBeNull();
        expect(pact.counters.milestonesAttested).toBe(1);
      }

      if (pact.status === 'Late') expect(pact.counters.lateMilestones).toBe(1);
      if (pact.status === 'Disputed') {
        expect(pact.resolution).toBeNull();
        expect(pact.disputedAt).not.toBeNull();
        expect(pact.disputeWindowEndsAt).toBe(pact.disputedAt + 604_800);
      }
      if (pact.scenario === 'resolved_dispute') {
        expect(pact.status).toBe('Breached');
        expect(pact.resolution).toMatchObject({ outcome: 'Breached', by: pact.resolver });
        expect(pact.resolvedAt).not.toBeNull();
      }
    }
  });

  it('is byte-deterministic and network-qualified', () => {
    const testnet = buildFixtureBundle('testnet');
    const testnetAgain = buildFixtureBundle('testnet');
    expect(testnet.data).toBe(testnetAgain.data);
    expect(testnet.manifest).toBe(testnetAgain.manifest);

    const futurenet = buildFixtureBundle('futurenet');
    expect(futurenet.data).not.toBe(testnet.data);
    expect(futurenet.manifest).not.toBe(testnet.manifest);
    expect(testnet.data).toContain('pactum:testnet:');
    expect(futurenet.data).toContain('pactum:futurenet:');

    const testnetFixtures = parseFixtures(testnet.data);
    const futurenetFixtures = parseFixtures(futurenet.data);
    expect(futurenetFixtures.pacts.map((pact) => pact.id)).not.toEqual(
      testnetFixtures.pacts.map((pact) => pact.id),
    );
    expect(futurenetFixtures.pacts.every((pact) => pact.id.startsWith('pactum:futurenet:'))).toBe(
      true,
    );
    expect(futurenetFixtures.networkFingerprint).not.toBe(testnetFixtures.networkFingerprint);
  });

  it('rejects unsupported networks and invalid fixture ids', () => {
    expect(() => buildFixtures('mainnet')).toThrowError(FixtureError);
    try {
      buildFixtures('mainnet');
    } catch (error) {
      expect(error).toBeInstanceOf(FixtureError);
      expect((error as FixtureError).code).toBe('UNSUPPORTED_NETWORK');
    }

    expect(() => fixtureId('testnet', 'Pending', 0)).toThrowError(FixtureError);
    expect(() => fixtureId('testnet', 'Pending', 10_000)).toThrowError(FixtureError);
    expect(() => fixtureId('testnet', 'Unknown', 1)).toThrowError(FixtureError);
    expect(() => fixtureId('mainnet', 'Pending', 1)).toThrowError(FixtureError);

    expect(() => buildFixtures('testnet')).not.toThrow();
    expect(() => buildFixtureBundle('testnet')).not.toThrow();
  });

  it('matches the SDK CommitmentStatus names and contract order', () => {
    expect(
      ['Pending', 'Fulfilled', 'Late', 'Breached', 'Disputed'].map(
        (status) => CommitmentStatus[status],
      ),
    ).toEqual([0, 1, 2, 3, 4]);

    const fixtures = buildFixtures('testnet') as unknown as Fixtures;
    expect(new Set(fixtures.pacts.map((pact) => pact.status))).toEqual(
      new Set(['Pending', 'Fulfilled', 'Late', 'Breached', 'Disputed']),
    );
  });

  it('commits only public keys and never secret material', async () => {
    const directory = await makeTempDirectory('secrets');
    const result = await writeFixtures({ network: 'testnet', outDir: directory });
    expect(result.changed).toBe(true);

    expect((await readdir(directory)).sort()).toEqual(['fixtures.json', 'fixtures.manifest.json']);

    const data = await readFile(join(directory, 'fixtures.json'), 'utf8');
    const manifest = await readFile(join(directory, 'fixtures.manifest.json'), 'utf8');

    for (const text of [data, manifest]) {
      expect(text).not.toMatch(/\bS[5-9A-HJ-NP-Za-km-z]{55}\b/);
      expect(text).not.toMatch(/\bseed\b/i);
      expect(text).not.toMatch(/\bprivate\b/i);
    }

    const fixtures = parseFixtures(data);
    assertNoSecretFields(fixtures);
    expect(fixtures.roles.buyer.publicKey).toMatch(/^G/);
    expect(fixtures.roles.seller.publicKey).toMatch(/^G/);
    expect(fixtures.roles.resolver.publicKey).toMatch(/^G/);
  });

  it('preserves unrelated data and is a no-op on repeated runs', async () => {
    const directory = await makeTempDirectory('isolated');
    const first = await writeFixtures({ network: 'testnet', outDir: directory });
    expect(first.changed).toBe(true);

    const sentinel = 'unrelated fixture data must survive\n';
    await writeFile(join(directory, 'keep-me.txt'), sentinel);
    const dataBefore = await readFile(join(directory, 'fixtures.json'), 'utf8');
    const manifestBefore = await readFile(join(directory, 'fixtures.manifest.json'), 'utf8');

    const second = await writeFixtures({ network: 'testnet', outDir: directory });
    expect(second.changed).toBe(false);
    expect(second.preserved).toEqual(['keep-me.txt']);
    expect(await readFile(join(directory, 'keep-me.txt'), 'utf8')).toBe(sentinel);
    expect(await readFile(join(directory, 'fixtures.json'), 'utf8')).toBe(dataBefore);
    expect(await readFile(join(directory, 'fixtures.manifest.json'), 'utf8')).toBe(manifestBefore);
    expect((await readdir(directory)).sort()).toEqual([
      'fixtures.json',
      'fixtures.manifest.json',
      'keep-me.txt',
    ]);
  });

  it('refuses to write into a non-empty directory without a manifest', async () => {
    const directory = await makeTempDirectory('occupied');
    await writeFile(join(directory, 'unrelated.txt'), 'keep me');

    await expect(writeFixtures({ network: 'testnet', outDir: directory })).rejects.toMatchObject({
      code: 'OUT_DIR_NOT_EMPTY',
    });
    expect(await readFile(join(directory, 'unrelated.txt'), 'utf8')).toBe('keep me');
    expect(await readdir(directory)).toEqual(['unrelated.txt']);
  });

  it('preserves existing fixture data without a manifest', async () => {
    const directory = await makeTempDirectory('unmanaged-fixture');
    const path = join(directory, 'fixtures.json');
    await writeFile(path, 'unrelated data');

    await expect(writeFixtures({ network: 'testnet', outDir: directory })).rejects.toMatchObject({
      code: 'OUT_DIR_NOT_EMPTY',
    });
    expect(await readFile(path, 'utf8')).toBe('unrelated data');
    expect(await readdir(directory)).toEqual(['fixtures.json']);
  });

  it('refuses to overwrite externally modified managed files', async () => {
    const directory = await makeTempDirectory('modified');
    await writeFixtures({ network: 'testnet', outDir: directory });

    const dataPath = join(directory, 'fixtures.json');
    await writeFile(dataPath, '{"tampered":true}\n');

    await expect(writeFixtures({ network: 'testnet', outDir: directory })).rejects.toMatchObject({
      code: 'MANAGED_FILE_MODIFIED',
    });
    expect(await readFile(dataPath, 'utf8')).toBe('{"tampered":true}\n');
  });

  it('detects drift during check without writing', async () => {
    const directory = await makeTempDirectory('drift');
    await writeFixtures({ network: 'testnet', outDir: directory });

    const dataPath = join(directory, 'fixtures.json');
    await writeFile(dataPath, `${await readFile(dataPath, 'utf8')}\n`);

    await expect(verifyFixtures({ network: 'testnet', outDir: directory })).rejects.toMatchObject({
      code: 'DATA_DRIFT',
    });
    expect((await readFile(dataPath, 'utf8')).endsWith('\n\n')).toBe(true);

    const clean = await makeTempDirectory('clean');
    await writeFixtures({ network: 'testnet', outDir: clean });
    await expect(verifyFixtures({ network: 'testnet', outDir: clean })).resolves.toMatchObject({
      ok: true,
      fixtureCount: 6,
    });
  });

  it('rejects a manifest from another network', async () => {
    const directory = await makeTempDirectory('network');
    await writeFixtures({ network: 'testnet', outDir: directory });

    await expect(verifyFixtures({ network: 'futurenet', outDir: directory })).rejects.toMatchObject(
      {
        code: 'NETWORK_MISMATCH',
      },
    );
  });
});

describe('role key derivation', () => {
  it('matches the committed public keys for both networks', () => {
    for (const network of ['testnet', 'futurenet'] as const) {
      for (const role of ROLE_NAMES) {
        expect(deriveRolePublicKey(network, role)).toBe(ROLE_PUBLIC_KEYS[network][role]);
      }
    }
  });
});

describe('CLI', () => {
  it('creates a missing directory and checks the result', async () => {
    const parent = await makeTempDirectory('cli-missing');
    const directory = join(parent, 'nested', 'fixtures');

    const generated = runCli(['generate', '--out', directory]);
    expect(generated.status).toBe(0);
    expect(generated.stdout).toContain('Updated 6 fixtures');
    expect(await readFile(join(directory, 'fixtures.json'), 'utf8')).toContain('pactum:testnet:');

    const checked = runCli(['check', '--out', directory]);
    expect(checked.status).toBe(0);
    expect(checked.stdout).toContain('OK: 6 fixtures');
  });

  it('keeps unrelated data across CLI runs', async () => {
    const directory = await makeTempDirectory('cli-isolated');
    expect(runCli(['generate', '--out', directory]).status).toBe(0);

    await writeFile(join(directory, 'keep-me.txt'), 'keep');
    const second = runCli(['generate', '--out', directory]);
    expect(second.status).toBe(0);
    expect(second.stdout).toContain('Verified 6 fixtures');
    expect(await readFile(join(directory, 'keep-me.txt'), 'utf8')).toBe('keep');
  });

  it('generates futurenet fixtures with network-qualified ids', async () => {
    const directory = await makeTempDirectory('cli-future');
    const generated = runCli(['generate', '--out', directory, '--network', 'futurenet']);
    expect(generated.status).toBe(0);

    const fixtures = parseFixtures(await readFile(join(directory, 'fixtures.json'), 'utf8'));
    expect(fixtures.pacts.every((pact) => pact.id.startsWith('pactum:futurenet:'))).toBe(true);

    const checked = runCli(['check', '--out', directory, '--network', 'futurenet']);
    expect(checked.status).toBe(0);
    expect(checked.stdout).toContain('OK: 6 fixtures');
  });

  it('exits nonzero and preserves data for an occupied directory', async () => {
    const directory = await makeTempDirectory('cli-occupied');
    await writeFile(join(directory, 'unrelated.txt'), 'keep');

    const result = runCli(['generate', '--out', directory]);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('OUT_DIR_NOT_EMPTY');
    expect(await readFile(join(directory, 'unrelated.txt'), 'utf8')).toBe('keep');
    expect(result.stdout).not.toMatch(/\bS[5-9A-HJ-NP-Za-km-z]{55}/);
  });

  it('exits 2 on usage errors and 1 on unsupported networks', async () => {
    const directory = await makeTempDirectory('cli-usage');

    expect(runCli(['generate']).status).toBe(2);
    expect(runCli(['bogus']).status).toBe(2);

    const result = runCli(['generate', '--out', directory, '--network', 'mainnet']);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('UNSUPPORTED_NETWORK');
    expect(await readdir(directory)).toEqual([]);
  });

  it('emits JSON without secret material', async () => {
    const directory = await makeTempDirectory('cli-json');
    const result = runCli(['generate', '--out', directory, '--json']);

    expect(result.status).toBe(0);
    const summary = JSON.parse(result.stdout);
    expect(summary.ok).toBe(true);
    expect(summary.fixtureCount).toBe(6);
    expect(result.stdout).not.toMatch(/\bS[5-9A-HJ-NP-Za-km-z]{55}/);
  });

  it('validates the committed fixtures', async () => {
    await expect(
      verifyFixtures({ network: 'testnet', outDir: committedFixtures }),
    ).resolves.toMatchObject({
      ok: true,
      fixtureCount: 6,
    });

    const checked = runCli(['check', '--out', committedFixtures]);
    expect(checked.status).toBe(0);
    expect(checked.stdout).toContain('OK: 6 fixtures');
  });
});
