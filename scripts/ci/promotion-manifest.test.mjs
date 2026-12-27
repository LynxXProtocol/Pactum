import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';

import {
  PromotionError,
  assertPromotionTransition,
  createManifest,
  verifyManifest,
} from './promotion-manifest.mjs';

const GIT_SHA = 'dc80a74abcdef0123456789abcdef0123456789a';

function artifactDir(files = { 'app.tar.gz': 'tested-bytes', 'contract.wasm': 'wasm-bytes' }) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pactum-promote-test-'));
  for (const [rel, content] of Object.entries(files)) {
    const abs = path.join(root, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content);
  }
  return { root, files: Object.keys(files) };
}

describe('promotion manifest (PACT-138)', () => {
  it('creates a deterministic manifest and verifies the same artifacts', () => {
    const { root, files } = artifactDir();
    const a = createManifest({ gitSha: GIT_SHA, from: 'build', to: 'staging', root, files });
    const b = createManifest({ gitSha: GIT_SHA, from: 'build', to: 'staging', root, files });
    assert.equal(a.digest, b.digest); // idempotent re-runs
    const summary = verifyManifest({ manifest: a, root, to: 'staging' });
    assert.equal(summary.artifactCount, 2);
    assert.equal(summary.gitSha, GIT_SHA);
  });

  it('fails closed on a tampered or rebuilt artifact', () => {
    const { root, files } = artifactDir();
    const manifest = createManifest({ gitSha: GIT_SHA, from: 'build', to: 'staging', root, files });
    fs.writeFileSync(path.join(root, 'app.tar.gz'), 'rebuilt-different-bytes');
    assert.throws(() => verifyManifest({ manifest, root }), /Checksum mismatch/);
  });

  it('fails closed on missing and unlisted extra files', () => {
    const { root, files } = artifactDir();
    const manifest = createManifest({ gitSha: GIT_SHA, from: 'build', to: 'staging', root, files });
    fs.rmSync(path.join(root, 'contract.wasm'));
    assert.throws(() => verifyManifest({ manifest, root }), /missing/);

    const again = artifactDir();
    const m2 = createManifest({
      gitSha: GIT_SHA,
      from: 'build',
      to: 'staging',
      root: again.root,
      files: again.files,
    });
    fs.writeFileSync(path.join(again.root, 'sneaky.sh'), 'echo pwned');
    assert.throws(() => verifyManifest({ manifest: m2, root: again.root }), /Unlisted file/);
  });

  it('fails closed on an altered manifest', () => {
    const { root, files } = artifactDir();
    const manifest = createManifest({ gitSha: GIT_SHA, from: 'build', to: 'staging', root, files });
    const altered = { ...manifest, gitSha: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' };
    assert.throws(() => verifyManifest({ manifest: altered, root }), /digest mismatch/);
  });

  it('enforces promotion order: no skipping staging, no backwards', () => {
    assert.doesNotThrow(() => assertPromotionTransition('build', 'staging'));
    assert.doesNotThrow(() => assertPromotionTransition('staging', 'production'));
    assert.throws(() => assertPromotionTransition('build', 'production'), PromotionError);
    assert.throws(() => assertPromotionTransition('production', 'staging'), PromotionError);
    assert.throws(() => assertPromotionTransition('staging', 'staging'), PromotionError);
    assert.throws(() => assertPromotionTransition('build', 'moon'), PromotionError);
  });

  it('production requires approval and the exact manifest staging accepted', () => {
    const { root, files } = artifactDir();
    const staged = createManifest({ gitSha: GIT_SHA, from: 'build', to: 'staging', root, files });

    assert.throws(
      () => createManifest({ gitSha: GIT_SHA, from: 'staging', to: 'production', root, files }),
      /approval/,
    );
    const prod = createManifest({
      gitSha: GIT_SHA,
      from: 'staging',
      to: 'production',
      root,
      files,
      approvedBy: 'operator-1',
    });
    assert.throws(() => verifyManifest({ manifest: prod, root }), /staged-manifest-digest|digest of the manifest/);
    assert.throws(
      () =>
        verifyManifest({
          manifest: prod,
          root,
          stagedManifestDigest: 'f'.repeat(64),
        }),
      /does not match the manifest staging accepted/,
    );
    const summary = verifyManifest({
      manifest: prod,
      root,
      stagedManifestDigest: staged.digest,
    });
    assert.equal(summary.to, 'production');
  });

  it('rejects path traversal and missing inputs at create time', () => {
    const { root } = artifactDir();
    assert.throws(
      () =>
        createManifest({
          gitSha: GIT_SHA,
          from: 'build',
          to: 'staging',
          root,
          files: ['../outside.txt'],
        }),
      /inside the artifact root/,
    );
    assert.throws(
      () => createManifest({ gitSha: 'nope', from: 'build', to: 'staging', root, files: ['a'] }),
      /git SHA/,
    );
    assert.throws(
      () =>
        createManifest({ gitSha: GIT_SHA, from: 'build', to: 'staging', root, files: ['gone'] }),
      /missing or unreadable/,
    );
  });
});
