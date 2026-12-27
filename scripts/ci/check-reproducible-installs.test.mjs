import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {
  EXPECTED_WORKSPACES,
  SHARED_HOST_REMOTE_PACKAGES,
  validateReproducibleInstalls,
} from './check-reproducible-installs.mjs';

/**
 * Build a minimal synthetic repository that satisfies every invariant, so
 * each test can break exactly one thing and assert the guard names it.
 */
function buildFixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pactum-repro-test-'));
  const write = (rel, content) => {
    const file = path.join(root, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
  };
  const writeJson = (rel, value) => write(rel, `${JSON.stringify(value, null, 2)}\n`);

  writeJson('package.json', {
    name: 'fixture-monorepo',
    version: '1.0.0',
    private: true,
    packageManager: 'npm@10.9.9',
    engines: { node: '>=22.22.0 <23', npm: '10.9.9' },
    workspaces: EXPECTED_WORKSPACES,
  });

  const lockPackages = {
    '': { name: 'fixture-monorepo', version: '1.0.0', workspaces: EXPECTED_WORKSPACES },
  };
  for (const name of SHARED_HOST_REMOTE_PACKAGES) {
    lockPackages[`node_modules/${name}`] = { version: '1.2.3' };
  }
  for (const ws of EXPECTED_WORKSPACES) {
    const pkg = {
      name: `@fixture/${ws.replaceAll('/', '-')}`,
      version: '0.1.0',
      dependencies: { react: '^1.0.0' },
      devDependencies: {},
    };
    writeJson(`${ws}/package.json`, pkg);
    lockPackages[ws] = { ...pkg };
  }
  writeJson('package-lock.json', {
    name: 'fixture-monorepo',
    version: '1.0.0',
    lockfileVersion: 3,
    packages: lockPackages,
  });

  write('.nvmrc', '22.24.0\n');
  write('.npmrc', 'engine-strict=true\n');
  write('rust-toolchain.toml', '[toolchain]\nchannel = "1.100.0"\n');
  write(
    '.github/workflows/ci.yml',
    [
      'jobs:',
      '  test:',
      '    steps:',
      '      - uses: actions/setup-node@v4',
      '        with:',
      '          node-version-file: .nvmrc',
      '      - uses: dtolnay/rust-toolchain@1.100.0',
      '      - run: npm ci',
      '      - run: cargo test --workspace --locked',
      '    services:',
      '      postgres:',
      '        image: timescale/timescaledb:2.32.3-pg16',
      '',
    ].join('\n'),
  );
  const manifestCopies = EXPECTED_WORKSPACES.map(
    (ws) => `COPY ${ws}/package.json ./${ws}/`,
  ).join('\n');
  for (const rel of ['backend/Dockerfile', 'frontend/Dockerfile']) {
    write(
      rel,
      `FROM node:22.24.0-alpine\n${manifestCopies}\nRUN npm ci -w backend --include-workspace-root=false\n`,
    );
  }
  write('.dockerignore', '**/.env\n**/.env.*\n!**/.env.example\n');
  write('docker-compose.yml', 'services:\n  redis:\n    image: redis:7.4.12-alpine\n');
  write(
    '.github/dependabot.yml',
    "version: 2\nupdates:\n  - package-ecosystem: 'npm'\n    directory: '/'\n",
  );
  write('vercel.json', JSON.stringify({ installCommand: 'npm ci -w frontend' }));
  write('contracts/Cargo.lock', '# fixture\n');
  write('contracts/Makefile', 'test:\n\tcargo test --workspace --locked\n');
  return root;
}

function expectFailure(root, pattern) {
  const result = validateReproducibleInstalls(root);
  assert.equal(result.valid, false, 'expected validation to fail');
  assert.ok(
    result.errors.some((e) => pattern.test(e)),
    `expected an error matching ${pattern}, got: ${result.errors.join('; ')}`,
  );
}

describe('Reproducible install guard (Pactum #402)', () => {
  it('passes on the real repository', () => {
    const result = validateReproducibleInstalls();
    assert.equal(result.valid, true, `errors: ${result.errors.join('; ')}`);
    assert.ok(result.checks.length >= 30, `expected many checks, got ${result.checks.length}`);
  });

  it('passes on a minimal valid fixture', () => {
    const result = validateReproducibleInstalls(buildFixture());
    assert.equal(result.valid, true, `errors: ${result.errors.join('; ')}`);
  });

  it('rejects a nested lockfile', () => {
    const root = buildFixture();
    fs.writeFileSync(path.join(root, 'frontend/package-lock.json'), '{}\n');
    expectFailure(root, /single lockfile.*frontend\/package-lock\.json/);
  });

  it('rejects a remote missing from the root workspace', () => {
    const root = buildFixture();
    const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
    pkg.workspaces = pkg.workspaces.filter((w) => w !== 'frontend-wizard-remote');
    fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify(pkg, null, 2));
    expectFailure(root, /workspace membership/);
  });

  it('rejects lockfile drift against a workspace package.json', () => {
    const root = buildFixture();
    const pkgPath = path.join(root, 'backend/package.json');
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
    pkg.dependencies.pdfkit = '0.15.2';
    fs.writeFileSync(pkgPath, JSON.stringify(pkg, null, 2));
    expectFailure(root, /lockfile entry backend/);
  });

  it('rejects host/remote shared-version skew', () => {
    const root = buildFixture();
    const lockPath = path.join(root, 'package-lock.json');
    const lock = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
    lock.packages['frontend-dashboard-remote/node_modules/react'] = { version: '9.9.9' };
    fs.writeFileSync(lockPath, JSON.stringify(lock, null, 2));
    expectFailure(root, /shared version react/);
  });

  it('rejects fallback installs in workflows', () => {
    const root = buildFixture();
    fs.appendFileSync(
      path.join(root, '.github/workflows/ci.yml'),
      '      - run: npm ci || npm install\n',
    );
    expectFailure(root, /no fallback installs/);
  });

  it('checks composite actions for unsafe dependency installs', () => {
    const root = buildFixture();
    const dir = path.join(root, '.github/actions/example');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'action.yml'), 'runs:\n  steps:\n    - run: npm ci || npm install\n');
    expectFailure(root, /no fallback installs/);
  });

  it('rejects floating Node and Rust versions in workflows', () => {
    const root = buildFixture();
    const file = path.join(root, '.github/workflows/ci.yml');
    const text = fs
      .readFileSync(file, 'utf8')
      .replace('node-version-file: .nvmrc', "node-version: '22.x'")
      .replace('dtolnay/rust-toolchain@1.100.0', 'dtolnay/rust-toolchain@stable');
    fs.writeFileSync(file, text);
    expectFailure(root, /Node from \.nvmrc/);
    expectFailure(root, /Rust toolchain pin/);
  });

  it('rejects cargo commands without --locked and unpinned cargo install', () => {
    const root = buildFixture();
    fs.appendFileSync(
      path.join(root, '.github/workflows/ci.yml'),
      '      - run: cargo build --release\n      - run: cargo install cargo-audit\n',
    );
    expectFailure(root, /cargo build --locked/);
    expectFailure(root, /pinned cargo install/);
  });

  it('rejects floating Docker and compose images', () => {
    const root = buildFixture();
    fs.writeFileSync(path.join(root, 'backend/Dockerfile'), 'FROM node:22-alpine\nRUN npm ci\n');
    fs.writeFileSync(
      path.join(root, 'docker-compose.yml'),
      'services:\n  db:\n    image: timescale/timescaledb:latest-pg16\n',
    );
    expectFailure(root, /Node image pin/);
    expectFailure(root, /pinned images/);
  });

  it('rejects partial-version compose tags but accepts full versions', () => {
    const root = buildFixture();
    // Fixture already uses redis:7.4.12-alpine and passes; 7.4 floats.
    fs.writeFileSync(
      path.join(root, 'docker-compose.yml'),
      'services:\n  redis:\n    image: redis:7.4-alpine\n',
    );
    expectFailure(root, /pinned images.*redis:7\.4-alpine/);
  });

  it('rejects a floating workflow service image anywhere in the file', () => {
    const root = buildFixture();
    fs.appendFileSync(
      path.join(root, '.github/workflows/ci.yml'),
      [
        '  other:',
        '    services:',
        '      db:',
        "        image: 'timescale/timescaledb:latest-pg16'",
        '    steps:',
        '      - run: echo done',
        '',
      ].join('\n'),
    );
    expectFailure(root, /pinned service images.*latest-pg16/);
  });

  it('rejects --locked passed to cargo kani', () => {
    const root = buildFixture();
    fs.appendFileSync(
      path.join(root, '.github/workflows/ci.yml'),
      '      - run: cargo kani -p registry --tests --locked\n',
    );
    expectFailure(root, /cargo kani lockfile stability/);
  });

  it('accepts cargo kani when Cargo.lock is verified with cargo metadata', () => {
    const root = buildFixture();
    fs.appendFileSync(
      path.join(root, '.github/workflows/ci.yml'),
      '      - run: cargo metadata --locked --no-deps --format-version 1 > /dev/null\n' +
        '      - run: cargo kani -p registry --tests\n',
    );
    const result = validateReproducibleInstalls(root);
    assert.equal(result.valid, true, `errors: ${result.errors.join('; ')}`);
  });

  it('rejects a Dockerfile missing a workspace manifest copy', () => {
    const root = buildFixture();
    const file = path.join(root, 'frontend/Dockerfile');
    const text = fs
      .readFileSync(file, 'utf8')
      .replace('COPY packages/settlement/package.json ./packages/settlement/\n', '');
    fs.writeFileSync(file, text);
    expectFailure(root, /workspace manifests copied.*packages\/settlement/);
  });

  it('rejects non-recursive env exclusion in .dockerignore', () => {
    const root = buildFixture();
    fs.writeFileSync(path.join(root, '.dockerignore'), '.env\n.env.*\n!.env.example\n');
    expectFailure(root, /env files excluded recursively/);
  });

  it('rejects npm install in vercel.json', () => {
    const root = buildFixture();
    fs.writeFileSync(
      path.join(root, 'vercel.json'),
      JSON.stringify({ buildCommand: 'cd frontend && npm install && npm run build' }),
    );
    expectFailure(root, /vercel\.json: no fallback installs/);
  });

  it('rejects per-package dependabot npm entries', () => {
    const root = buildFixture();
    fs.writeFileSync(
      path.join(root, '.github/dependabot.yml'),
      "version: 2\nupdates:\n  - package-ecosystem: 'npm'\n    directory: '/frontend'\n",
    );
    expectFailure(root, /dependabot npm directory/);
  });
});
