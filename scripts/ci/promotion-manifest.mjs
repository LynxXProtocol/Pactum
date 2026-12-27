#!/usr/bin/env node
/**
 * promotion-manifest.mjs — release build + environment promotion guard
 * (PACT-138, issue #462).
 *
 * Promotion moves ONE tested artifact set through staging and then
 * production-like environments. The thing that must never happen is a
 * different (rebuilt, tampered, or partial) artifact set reaching the next
 * environment than the one that was tested. So every promotion carries a
 * manifest: the git SHA the artifacts were built from, and a SHA-256 +
 * size for every artifact file. Before an environment accepts a promotion,
 * this tool re-hashes the downloaded artifacts and fails closed on any
 * mismatch, missing file, or unlisted extra file.
 *
 * Promotion order is also enforced here, not just in the workflow YAML:
 * artifacts may enter `staging` from a build, and `production` only from
 * `staging` with an approval record. Skipping staging, promoting backwards,
 * or promoting to production without approval all fail closed.
 *
 * The manifest contains no secrets and no personal data — only paths,
 * hashes, sizes, the source SHA, and environment names — so it is safe to
 * print in CI logs and attach to a release.
 *
 * Usage:
 *   node scripts/ci/promotion-manifest.mjs create \
 *     --git-sha <sha> --from build --to staging \
 *     --root <artifact-dir> --out manifest.json <file...>
 *   node scripts/ci/promotion-manifest.mjs verify \
 *     --manifest manifest.json --root <artifact-dir> \
 *     --to production --approved-by <operator> --staged-manifest-digest <hex>
 *
 * Exit code 0 = promotion may proceed; 1 = fail closed, reason on stderr.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const MANIFEST_VERSION = 1;

/** Environments in promotion order. `build` is the origin, not a deploy target. */
export const PROMOTION_ORDER = ['build', 'staging', 'production'];

const SHA256_HEX = /^[0-9a-f]{64}$/;
const GIT_SHA = /^[0-9a-f]{7,64}$/i;

export class PromotionError extends Error {
  constructor(message) {
    super(message);
    this.name = 'PromotionError';
  }
}

export function sha256Hex(data) {
  return crypto.createHash('sha256').update(data).digest('hex');
}

/**
 * The only legal transitions: build -> staging, staging -> production.
 * Anything else (skip, backwards, same-env, unknown env) fails closed.
 */
export function assertPromotionTransition(from, to) {
  const fromIdx = PROMOTION_ORDER.indexOf(from);
  const toIdx = PROMOTION_ORDER.indexOf(to);
  if (fromIdx === -1 || toIdx === -1) {
    throw new PromotionError(
      `Unknown environment in promotion ${from} -> ${to}; known: ${PROMOTION_ORDER.join(', ')}`,
    );
  }
  if (toIdx !== fromIdx + 1) {
    throw new PromotionError(
      `Illegal promotion ${from} -> ${to}: artifacts must pass through ` +
        `${PROMOTION_ORDER.slice(1).join(' then ')} in order, one step at a time`,
    );
  }
}

/**
 * Build a manifest for `files` (paths relative to `root`). Deterministic:
 * the same artifact bytes, SHA and environments always produce the same
 * manifest and digest, so re-running a promotion is idempotent.
 */
export function createManifest({ gitSha, from, to, root, files, approvedBy } = {}) {
  if (!gitSha || !GIT_SHA.test(gitSha)) {
    throw new PromotionError(`A valid git SHA is required, got: ${gitSha ?? '(missing)'}`);
  }
  assertPromotionTransition(from, to);
  if (to === 'production' && !approvedBy) {
    throw new PromotionError(
      'Promotion to production requires an approval record (--approved-by)',
    );
  }
  if (!Array.isArray(files) || files.length === 0) {
    throw new PromotionError('At least one artifact file is required');
  }
  const artifacts = [...files].sort().map((input) => {
    // Normalize so './app.tar.gz' and 'app.tar.gz' are the same entry.
    const rel = path.posix.normalize(input.replace(/\\/g, '/'));
    if (path.isAbsolute(rel) || rel.split('/').includes('..') || rel === '.') {
      throw new PromotionError(`Artifact path must stay inside the artifact root: ${input}`);
    }
    const abs = path.join(root, rel);
    let data;
    try {
      data = fs.readFileSync(abs);
    } catch {
      throw new PromotionError(`Artifact file is missing or unreadable: ${rel}`);
    }
    return { path: rel, sha256: sha256Hex(data), size: data.length };
  });
  const manifest = {
    version: MANIFEST_VERSION,
    gitSha: gitSha.toLowerCase(),
    from,
    to,
    ...(approvedBy ? { approvedBy } : {}),
    artifacts,
  };
  return { ...manifest, digest: manifestDigest(manifest) };
}

/** Digest over the artifact identity: everything except the digest itself
 * and the approval record, so staging (no approval) and production
 * (approved) manifests over the same artifacts share the staged digest. */
export function manifestDigest(manifest) {
  const { digest: _ignored, approvedBy: _approval, ...body } = manifest;
  return sha256Hex(JSON.stringify(body));
}

function assertManifestShape(manifest) {
  if (!manifest || typeof manifest !== 'object') {
    throw new PromotionError('Manifest is not a JSON object');
  }
  if (manifest.version !== MANIFEST_VERSION) {
    throw new PromotionError(`Unsupported manifest version: ${manifest.version}`);
  }
  if (!GIT_SHA.test(manifest.gitSha ?? '')) {
    throw new PromotionError('Manifest gitSha is missing or malformed');
  }
  assertPromotionTransition(manifest.from, manifest.to);
  if (!Array.isArray(manifest.artifacts) || manifest.artifacts.length === 0) {
    throw new PromotionError('Manifest lists no artifacts');
  }
  for (const a of manifest.artifacts) {
    if (!a.path || !SHA256_HEX.test(a.sha256 ?? '') || !Number.isInteger(a.size) || a.size < 0) {
      throw new PromotionError(`Malformed artifact entry in manifest: ${JSON.stringify(a)}`);
    }
  }
  if (manifest.digest !== manifestDigest(manifest)) {
    throw new PromotionError('Manifest digest mismatch: the manifest itself was altered');
  }
}

/**
 * Verify that the artifacts under `root` are exactly the ones the manifest
 * describes, and that this promotion step is legal. Fails closed (throws
 * PromotionError) on: altered manifest, illegal transition, missing
 * approval for production, a staged-digest mismatch (production must
 * promote the exact manifest that staging accepted), missing/extra files,
 * or any checksum/size mismatch.
 *
 * Returns a summary safe to log: environments, git SHA, artifact count.
 */
export function verifyManifest({ manifest, root, to, approvedBy, stagedManifestDigest } = {}) {
  assertManifestShape(manifest);
  if (to !== undefined && manifest.to !== to) {
    throw new PromotionError(
      `Manifest promotes to ${manifest.to}, but this job deploys to ${to}`,
    );
  }
  if (manifest.to === 'production') {
    if (!approvedBy && !manifest.approvedBy) {
      throw new PromotionError('Promotion to production requires an approval record');
    }
    if (!stagedManifestDigest) {
      throw new PromotionError(
        'Promotion to production requires the digest of the manifest staging accepted ' +
          '(--staged-manifest-digest), so production runs exactly what staging tested',
      );
    }
    // The production manifest differs from the staging one only in
    // from/to/approval; the artifact set and source SHA must be identical.
    // Recompute what the staging manifest digest would have been.
    const { approvedBy: _a, digest: _d, ...rest } = manifest;
    const stagedDigest = manifestDigest({ ...rest, from: 'build', to: 'staging' });
    if (stagedDigest !== stagedManifestDigest) {
      throw new PromotionError(
        'Artifact set does not match the manifest staging accepted; refusing to promote ' +
          'untested artifacts to production',
      );
    }
  }

  const listed = new Set();
  for (const artifact of manifest.artifacts) {
    if (path.isAbsolute(artifact.path) || artifact.path.split(/[\\/]/).includes('..')) {
      throw new PromotionError(`Artifact path escapes the artifact root: ${artifact.path}`);
    }
    listed.add(path.posix.normalize(artifact.path.replace(/\\/g, '/')));
    const abs = path.join(root, artifact.path);
    let data;
    try {
      data = fs.readFileSync(abs);
    } catch {
      throw new PromotionError(`Artifact missing at promotion time: ${artifact.path}`);
    }
    if (data.length !== artifact.size || sha256Hex(data) !== artifact.sha256) {
      throw new PromotionError(
        `Checksum mismatch for ${artifact.path}: artifact differs from the tested build`,
      );
    }
  }
  // No unlisted extras: a partial or polluted artifact directory fails closed.
  const present = listFilesRecursive(root);
  for (const rel of present) {
    if (!listed.has(rel)) {
      throw new PromotionError(`Unlisted file in artifact directory: ${rel}`);
    }
  }

  return {
    gitSha: manifest.gitSha,
    from: manifest.from,
    to: manifest.to,
    artifactCount: manifest.artifacts.length,
    digest: manifest.digest,
  };
}

function listFilesRecursive(root, prefix = '') {
  const out = [];
  for (const entry of fs.readdirSync(path.join(root, prefix), { withFileTypes: true })) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) out.push(...listFilesRecursive(root, rel));
    else out.push(rel);
  }
  return out;
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

function parseArgs(argv) {
  const [command, ...rest] = argv;
  const flags = {};
  const positional = [];
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i];
    if (arg.startsWith('--')) {
      flags[arg.slice(2)] = rest[++i];
    } else {
      positional.push(arg);
    }
  }
  return { command, flags, positional };
}

function main(argv) {
  const { command, flags, positional } = parseArgs(argv);
  try {
    if (command === 'create') {
      const manifest = createManifest({
        gitSha: flags['git-sha'],
        from: flags.from,
        to: flags.to,
        root: flags.root ?? '.',
        files: positional,
        approvedBy: flags['approved-by'],
      });
      const json = `${JSON.stringify(manifest, null, 2)}\n`;
      if (flags.out) fs.writeFileSync(flags.out, json);
      else process.stdout.write(json);
      console.error(
        `promotion manifest created: ${manifest.from} -> ${manifest.to} ` +
          `sha=${manifest.gitSha} artifacts=${manifest.artifacts.length} digest=${manifest.digest}`,
      );
      return 0;
    }
    if (command === 'verify') {
      if (!flags.manifest) throw new PromotionError('--manifest is required');
      const manifest = JSON.parse(fs.readFileSync(flags.manifest, 'utf8'));
      const summary = verifyManifest({
        manifest,
        root: flags.root ?? '.',
        to: flags.to,
        approvedBy: flags['approved-by'],
        stagedManifestDigest: flags['staged-manifest-digest'],
      });
      console.log(
        `promotion verified: ${summary.from} -> ${summary.to} sha=${summary.gitSha} ` +
          `artifacts=${summary.artifactCount} digest=${summary.digest}`,
      );
      return 0;
    }
    console.error('usage: promotion-manifest.mjs <create|verify> [flags] [files...]');
    return 1;
  } catch (err) {
    console.error(`promotion refused: ${err.message}`);
    return 1;
  }
}

const isMain =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  process.exit(main(process.argv.slice(2)));
}
