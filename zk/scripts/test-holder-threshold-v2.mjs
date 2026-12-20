// Local test ceremony only. Never use these keys for deployed verification.
import { execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { cpSync, mkdtempSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const zk = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const scratch = mkdtempSync(join(tmpdir(), 'pactum-holder-v2-test-'));
const build = join(scratch, 'build');
const source = join(scratch, 'source');
const snarkCli = resolve(dirname(require.resolve('snarkjs')), '../cli.js');
const library = join(dirname(require.resolve('circomlib/package.json')), 'circuits');
const run = (command, args, env = process.env) =>
  execFileSync(command, args, { cwd: scratch, stdio: 'inherit', env });
const snark = (...args) => run(process.execPath, [snarkCli, ...args]);
const entropy = () => '-e=' + randomBytes(32).toString('hex');

try {
  mkdirSync(source);
  mkdirSync(build);
  cpSync(library, join(scratch, 'lib'), { recursive: true });
  for (const file of ['merkle.circom', 'holder_threshold_v2_template.circom', 'holder_threshold_v2.circom']) {
    cpSync(join(zk, 'circuits', file), join(source, file));
  }
  cpSync(join(zk, 'test/holder_threshold_v2_fixture.circom'), join(source, 'holder_threshold_v2_fixture.circom'));
  for (const circuit of ['holder_threshold_v2', 'holder_threshold_v2_fixture']) {
    run(process.env.CIRCOM_BIN || 'circom', [
      `source/${circuit}.circom`, '--r1cs', '--wasm', '--sym', '-l', 'lib', '-l', 'source', '-o', 'build',
    ]);
  }
  // Both contributions are necessary for meaningful proof-binding tests.
  snark('powersoftau', 'new', 'bn128', '12', 'build/initial.ptau');
  snark('powersoftau', 'contribute', 'build/initial.ptau', 'build/contributed.ptau', '--name=local-test', entropy());
  snark('powersoftau', 'prepare', 'phase2', 'build/contributed.ptau', 'build/phase2.ptau');
  snark('groth16', 'setup', 'build/holder_threshold_v2_fixture.r1cs', 'build/phase2.ptau', 'build/initial.zkey');
  snark('zkey', 'contribute', 'build/initial.zkey', 'build/dev_fixture.zkey', '--name=local-test', entropy());
  snark('zkey', 'export', 'verificationkey', 'build/dev_fixture.zkey', 'build/dev_vkey.json');
  for (const artifact of ['holder_threshold_v2.r1cs', 'holder_threshold_v2_js/holder_threshold_v2.wasm']) {
    console.log('SHA256', artifact, createHash('sha256').update(readFileSync(join(build, artifact))).digest('hex'));
  }
  run(process.execPath, ['--test', join(zk, 'integration/holder-threshold-v2.test.ts')], {
    ...process.env, HOLDER_V2_ARTIFACT_DIR: build,
  });
} finally {
  if (process.env.HOLDER_V2_KEEP_ARTIFACTS === '1') console.log('Test artifacts:', scratch);
  else rmSync(scratch, { recursive: true, force: true });
}
