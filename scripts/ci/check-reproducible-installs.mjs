#!/usr/bin/env node
/**
 * check-reproducible-installs.mjs — CI guard for reproducible installs (#402).
 *
 * Pactum has ONE JavaScript installation strategy: the root npm workspace
 * and its single package-lock.json. Every package — backend, the frontend
 * host, both Module Federation remotes, the SDK, the CLI, evm and zk — is a
 * workspace member installed with `npm ci` from the repository root (a
 * workspace-scoped `npm ci -w <dir>` resolves the same locked graph).
 * Nested lockfiles are forbidden: npm ignores them inside a workspace, so
 * they only mislead readers, cache keys and Docker builds into resolving a
 * second, different graph.
 *
 * This guard fails loudly, with the file and the fix, when any of that
 * drifts: a nested lockfile reappears, a workflow falls back to
 * `npm install`, Node/Rust/image versions float again, a Cargo command
 * drops `--locked`, or the host and remotes stop resolving the same
 * Module Federation shared-singleton versions.
 *
 * See docs/reproducible-installs.md for the full strategy.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..', '..');

export const EXPECTED_WORKSPACES = [
  'backend',
  'frontend',
  'frontend-dashboard-remote',
  'frontend-wizard-remote',
  'sdk/js',
  'packages/cli',
  'evm',
  'zk',
];

// Packages the Module Federation host and remotes must resolve identically;
// a version skew here breaks shared-singleton deduplication at runtime.
export const SHARED_HOST_REMOTE_PACKAGES = [
  'react',
  'react-dom',
  '@tanstack/react-query',
  '@module-federation/vite',
  'vite',
];

const HOST_AND_REMOTES = ['frontend', 'frontend-dashboard-remote', 'frontend-wizard-remote'];

function readText(root, rel) {
  const file = path.join(root, rel);
  return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
}

function readJson(root, rel) {
  const text = readText(root, rel);
  if (text === null) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function findNestedLockfiles(root) {
  const found = [];
  const skip = new Set(['node_modules', '.git', 'target', 'dist', '.mf']);
  const walk = (dir, rel) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (skip.has(entry.name)) continue;
      const entryRel = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) walk(path.join(dir, entry.name), entryRel);
      else if (entry.name === 'package-lock.json' && entryRel !== 'package-lock.json') {
        found.push(entryRel);
      }
    }
  };
  walk(root, '');
  return found.sort();
}

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((k) => [k, canonical(value[k])]),
    );
  }
  return value ?? null;
}

function deepEqual(a, b) {
  return JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));
}

/**
 * Validate the reproducible-install invariants under `root`.
 * Returns { valid, errors, checks } where each check is
 * { name, ok, detail } so CI output shows exactly what passed and failed.
 */
export function validateReproducibleInstalls(root = REPO_ROOT, options = {}) {
  const expectedWorkspaces = options.expectedWorkspaces ?? EXPECTED_WORKSPACES;
  const errors = [];
  const checks = [];
  const check = (name, ok, detail) => {
    checks.push({ name, ok, detail });
    if (!ok) errors.push(`${name}: ${detail}`);
  };

  // --- Single workspace, single lockfile ---------------------------------
  const rootPkg = readJson(root, 'package.json');
  check('root package.json', rootPkg !== null, 'package.json missing or invalid JSON');
  const workspaces = rootPkg?.workspaces ?? [];
  check(
    'workspace membership',
    deepEqual([...workspaces].sort(), [...expectedWorkspaces].sort()),
    `workspaces are [${workspaces.join(', ')}], expected [${expectedWorkspaces.join(', ')}] ` +
      '(host and both remotes must be members of the one root workspace)',
  );

  const nested = findNestedLockfiles(root);
  check(
    'single lockfile',
    nested.length === 0,
    `nested lockfile(s) ${nested.join(', ')} would resolve a second graph; ` +
      'delete them and install from the root package-lock.json only',
  );

  const lock = readJson(root, 'package-lock.json');
  check('root lockfile', lock !== null, 'package-lock.json missing or invalid JSON');
  if (lock) {
    check(
      'lockfile version',
      lock.lockfileVersion === 3,
      `lockfileVersion is ${lock.lockfileVersion}, expected 3 (regenerate with the pinned npm)`,
    );
    const lockRoot = lock.packages?.[''] ?? {};
    check(
      'lockfile workspace list',
      deepEqual([...(lockRoot.workspaces ?? [])].sort(), [...workspaces].sort()),
      'package-lock.json workspace list does not match package.json; ' +
        'run `npm install --package-lock-only --ignore-scripts` at the root and commit the result',
    );
    for (const ws of workspaces) {
      const pkg = readJson(root, `${ws}/package.json`);
      const entry = lock.packages?.[ws];
      if (!pkg || !entry) {
        check(`lockfile entry ${ws}`, false, `${ws} missing from package.json files or lockfile`);
        continue;
      }
      const fields = ['version', 'dependencies', 'devDependencies'];
      const drift = fields.filter((f) => !deepEqual(pkg[f], entry[f]));
      // npm omits the workspace name from the lockfile when it equals the
      // directory basename (e.g. frontend/), so accept that omission.
      const lockName = entry.name ?? path.posix.basename(ws);
      if (pkg.name !== lockName) drift.push('name');
      check(
        `lockfile entry ${ws}`,
        drift.length === 0,
        `${ws}/package.json ${drift.join('/')} differ(s) from the lockfile; ` +
          '`npm ci` would fail with EUSAGE — regenerate the root lockfile and commit it',
      );
    }

    // Host/remotes shared-singleton versions must be identical.
    const resolveVersion = (ws, name) =>
      lock.packages?.[`${ws}/node_modules/${name}`]?.version ??
      lock.packages?.[`node_modules/${name}`]?.version ??
      null;
    for (const name of SHARED_HOST_REMOTE_PACKAGES) {
      const versions = HOST_AND_REMOTES.map((ws) => resolveVersion(ws, name));
      check(
        `shared version ${name}`,
        versions.every((v) => v !== null && v === versions[0]),
        `${name} resolves to ${HOST_AND_REMOTES.map((ws, i) => `${ws}=${versions[i]}`).join(', ')}; ` +
          'host and remotes must share one version from the root lockfile',
      );
    }
  }

  // --- Pinned toolchains ---------------------------------------------------
  const nvmrc = readText(root, '.nvmrc')?.trim() ?? '';
  check(
    'Node pin (.nvmrc)',
    /^\d+\.\d+\.\d+$/.test(nvmrc),
    `.nvmrc contains "${nvmrc}", expected an exact Node version such as 22.24.0`,
  );
  check(
    'npm pin (packageManager)',
    /^npm@\d+\.\d+\.\d+$/.test(rootPkg?.packageManager ?? ''),
    `packageManager is "${rootPkg?.packageManager}", expected "npm@<exact version>"`,
  );
  check(
    'Node engines range',
    typeof rootPkg?.engines?.node === 'string' && rootPkg.engines.node.length > 0,
    'root package.json must declare engines.node so unsupported Node versions fail explicitly',
  );
  const npmrc = readText(root, '.npmrc') ?? '';
  check(
    'engine-strict (.npmrc)',
    /^engine-strict\s*=\s*true$/m.test(npmrc),
    '.npmrc must set engine-strict=true so a wrong Node version fails instead of warning',
  );

  const rustToolchain = readText(root, 'rust-toolchain.toml') ?? '';
  const rustChannel = rustToolchain.match(/channel\s*=\s*"([^"]+)"/)?.[1] ?? '';
  check(
    'Rust pin (rust-toolchain.toml)',
    /^\d+\.\d+\.\d+$/.test(rustChannel),
    `rust-toolchain.toml channel is "${rustChannel}", expected an exact version such as 1.100.0`,
  );

  // --- Workflows: no fallback installs, no floating toolchains ------------
  const workflowsDir = path.join(root, '.github', 'workflows');
  const workflowFiles = fs.existsSync(workflowsDir)
    ? fs
        .readdirSync(workflowsDir)
        .filter((f) => /\.ya?ml$/.test(f))
        .sort()
    : [];
  check('workflows present', workflowFiles.length > 0, 'no workflow files under .github/workflows');
  for (const file of workflowFiles) {
    const rel = `.github/workflows/${file}`;
    const text = readText(root, rel) ?? '';
    // Comment lines may legitimately mention the forbidden patterns when
    // explaining why they were removed; only executable lines count.
    const lines = text.split('\n').filter((l) => !l.trimStart().startsWith('#'));
    const body = lines.join('\n');

    check(
      `${rel}: no fallback installs`,
      !/\bnpm\s+install\b/.test(body) && !/\|\|\s*npm\b/.test(body),
      'workflows must install with `npm ci` only; `npm install` (or `npm ci || npm install`) ' +
        'silently resolves a different graph when the lockfile drifts',
    );
    const setupNodeCount = (body.match(/actions\/setup-node@/g) ?? []).length;
    const nodeVersionFileCount = (body.match(/node-version-file:\s*\.nvmrc/g) ?? []).length;
    check(
      `${rel}: Node from .nvmrc`,
      setupNodeCount === nodeVersionFileCount && !/^\s*node-version:/m.test(body),
      'every actions/setup-node step must use `node-version-file: .nvmrc` (no floating 22.x)',
    );
    const rustRefs = [...body.matchAll(/dtolnay\/rust-toolchain@([^\s]+)/g)].map((m) => m[1]);
    check(
      `${rel}: Rust toolchain pin`,
      rustRefs.every((ref) => ref === rustChannel),
      `dtolnay/rust-toolchain refs [${rustRefs.join(', ')}] must all be @${rustChannel} ` +
        'to match rust-toolchain.toml (no @stable)',
    );
    for (const line of lines) {
      // Only lines that actually invoke cargo (a `run:` command or a line
      // inside a run block), not job/step names mentioning it.
      const trimmed = line.trim();
      if (!trimmed.startsWith('cargo ') && !trimmed.includes('run: cargo ')) continue;
      if (trimmed.includes('cargo kani setup')) continue;
      const cargo = line.match(/\bcargo\s+(build|test|clippy|kani|install)\b(.*)/);
      if (!cargo) continue;
      const [, subcommand, rest] = cargo;
      if (subcommand === 'install') {
        check(
          `${rel}: pinned cargo install`,
          rest.includes('--locked') && /(--version|--tag|--rev)\b/.test(rest),
          `"${line.trim()}" must pin an exact version (--locked --version/--tag/--rev)`,
        );
      } else {
        check(
          `${rel}: cargo ${subcommand} --locked`,
          rest.includes('--locked') || line.includes('--locked'),
          `"${line.trim()}" must pass --locked so Cargo.lock is honoured exactly`,
        );
      }
    }
    check(
      `${rel}: pinned service images`,
      !/image:\s*\S+:latest(-\S+)?\s*$/.test(body),
      'service images must pin an exact version tag, not :latest*',
    );
    check(
      `${rel}: root lockfile cache keys`,
      !/hashFiles\('[^']*\/package-lock\.json'\)/.test(
        body.replaceAll("hashFiles('package-lock.json')", ''),
      ),
      'cache keys must hash the root package-lock.json, not a nested lockfile',
    );
  }

  // --- Dockerfiles and compose ---------------------------------------------
  for (const rel of ['backend/Dockerfile', 'frontend/Dockerfile']) {
    const text = readText(root, rel);
    if (text === null) {
      check(rel, false, `${rel} missing`);
      continue;
    }
    const body = text
      .split('\n')
      .filter((l) => !l.trimStart().startsWith('#'))
      .join('\n');
    check(
      `${rel}: no fallback installs`,
      !/\bnpm\s+install\b/.test(body) && /\bnpm\s+ci\b/.test(body),
      `${rel} must install with \`npm ci\` from the root lockfile only`,
    );
    const nodeImages = [...body.matchAll(/^FROM\s+node:([^\s]+)/gm)].map((m) => m[1]);
    check(
      `${rel}: Node image pin`,
      nodeImages.length > 0 && nodeImages.every((tag) => tag === `${nvmrc}-alpine`),
      `${rel} Node image tag(s) [${nodeImages.join(', ')}] must be ${nvmrc}-alpine to match .nvmrc`,
    );
  }

  for (const rel of [
    'docker-compose.yml',
    'docker-compose.e2e.yml',
    'backend/docker-compose.yml',
  ]) {
    const text = readText(root, rel);
    if (text === null) continue;
    const images = [...text.matchAll(/^\s*image:\s*(\S+)\s*$/gm)].map((m) => m[1]);
    const floating = images.filter((image) => {
      const tag = image.split(':').pop() ?? '';
      return !/\d+\.\d+/.test(tag) && !image.includes('@sha256:');
    });
    check(
      `${rel}: pinned images`,
      floating.length === 0,
      `image(s) ${floating.join(', ')} float; pin an exact version tag (see docs/reproducible-installs.md)`,
    );
  }

  const vercel = readText(root, 'vercel.json');
  if (vercel !== null) {
    check(
      'vercel.json: no fallback installs',
      !/\bnpm\s+install\b/.test(vercel),
      'vercel.json must install with `npm ci` from the root lockfile, not `npm install`',
    );
  }

  // --- Dependabot and Cargo -------------------------------------------------
  const dependabot = readText(root, '.github/dependabot.yml') ?? '';
  const npmDirectories = [
    ...dependabot.matchAll(/package-ecosystem:\s*'npm'[\s\S]*?directory:\s*'([^']+)'/g),
  ].map((m) => m[1]);
  check(
    'dependabot npm directory',
    deepEqual(npmDirectories, ['/']),
    `dependabot npm directories are [${npmDirectories.join(', ')}], expected ['/'] ` +
      '(one root lockfile means one npm update entry)',
  );

  check(
    'Cargo.lock present',
    readText(root, 'contracts/Cargo.lock') !== null,
    'contracts/Cargo.lock must be committed so `cargo --locked` can reproduce the graph',
  );
  const makefile = readText(root, 'contracts/Makefile') ?? '';
  for (const line of makefile.split('\n')) {
    if (/^\s*cargo\s+(build|test)\b/.test(line)) {
      check(
        'contracts/Makefile: cargo --locked',
        line.includes('--locked'),
        `"${line.trim()}" must pass --locked`,
      );
    }
  }

  return { valid: errors.length === 0, errors, checks };
}

function main() {
  const result = validateReproducibleInstalls();
  for (const { name, ok, detail } of result.checks) {
    console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : `\n      ${detail}`}`);
  }
  if (!result.valid) {
    console.error(
      `\nReproducible-install check FAILED (${result.errors.length} problem(s)). ` +
        'See docs/reproducible-installs.md.',
    );
    process.exit(1);
  }
  console.log(`\nReproducible-install check passed (${result.checks.length} checks).`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  main();
}
