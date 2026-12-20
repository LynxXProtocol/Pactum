#!/usr/bin/env node
//
// Writes build/artifact-manifest.json for the browser-local prover (PACT-148).
//
// The manifest pins the circuit build the prover drives — manifest schema, circuit
// name and semver, tree depth, public-signal layout — and the SHA-256 of the WASM
// witness generator and the proving key. The prover refuses any manifest it does not
// understand and any artifact whose bytes do not match, so serve this file next to
// the artifacts it names (artifact URLs are resolved relative to the manifest URL).
//
// Usage: node scripts/write-artifact-manifest.mjs [circuitVersion]   (default 1.0.0)

import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { buildArtifactManifest } from '../src/localProver.ts';

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const buildDir = join(packageRoot, 'build');
const circuitVersion = process.argv[2] ?? '1.0.0';

const files = {
  wasm: 'trust_threshold_js/trust_threshold.wasm',
  zkey: 'trust_threshold_final.zkey',
};

function ref(relativePath) {
  const absolute = join(buildDir, relativePath);
  if (!existsSync(absolute)) {
    console.error(`Missing ${absolute} — run \`npm run build:circuit\` first.`);
    process.exit(1);
  }
  const sha256 = createHash('sha256').update(readFileSync(absolute)).digest('hex');
  return { url: relativePath, sha256 };
}

const manifest = buildArtifactManifest({
  circuitVersion,
  wasm: ref(files.wasm),
  zkey: ref(files.zkey),
});

const outputPath = join(buildDir, 'artifact-manifest.json');
writeFileSync(outputPath, `${JSON.stringify(manifest, null, 2)}\n`);
console.log(`Wrote ${outputPath}`);
console.log(`  ${manifest.circuit} ${manifest.circuitVersion} (${manifest.manifestVersion})`);
console.log(`  wasm sha256 ${manifest.wasm.sha256}`);
console.log(`  zkey sha256 ${manifest.zkey.sha256}`);
