/**
 * Settlement Failure & Recovery Matrix Guard and Fixture Diagnoser (PACT-050 / Issue #369)
 *
 * Verifies that:
 *   1. docs/payment-pacts/fixtures/settlement-failure-recovery-matrix.json has 100%
 *      parity (error codes + HTTP statuses) with packages/settlement/src/errors.ts;
 *   2. docs/payment-pacts/settlement-failure-recovery-matrix.md documents every
 *      SettlementErrorCode and every one of the five supplied failed-transaction fixtures;
 *   3. Every relative link and cited sourceModule path exists in the repository;
 *   4. All five supplied failed-transaction fixtures diagnose unambiguously to their
 *      expected actor, intervention tier, safe recovery action, and expected effect;
 *   5. No secret-shaped material (Stellar secret seeds, PEM blocks, bearer tokens)
 *      appears in the matrix doc or fixture bundle.
 *
 * Usage:
 *   node scripts/ci/check-settlement-recovery-matrix.mjs check
 *   node scripts/ci/check-settlement-recovery-matrix.mjs diagnose
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ERRORS_TS_REL = 'packages/settlement/src/errors.ts';
export const MATRIX_JSON_REL = 'docs/payment-pacts/fixtures/settlement-failure-recovery-matrix.json';
export const MATRIX_MD_REL = 'docs/payment-pacts/settlement-failure-recovery-matrix.md';

const VALID_INTERVENTIONS = new Set([
  'self_service',
  'operator_reconciliation',
  'provider_intervention',
  'resolver_intervention',
  'issuer_intervention',
]);

const SECRET_PATTERNS = [
  { name: 'Stellar secret key (S...)', pattern: /\bS[A-Z2-7]{55}\b/ },
  { name: 'PEM private key block', pattern: /-----BEGIN [A-Z ]*PRIVATE KEY-----/ },
  { name: 'bearer token literal', pattern: /\bBearer\s+[A-Za-z0-9._-]{24,}/ },
];

export function repoRootFromModule() {
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
}

/**
 * Parses `SettlementErrorCode` union and `STATUS_BY_CODE` map from
 * `packages/settlement/src/errors.ts` without requiring a TypeScript build.
 */
export function parseSettlementErrorsSource(sourceText) {
  const unionMatch = sourceText.match(/export\s+type\s+SettlementErrorCode\s*=([\s\S]*?);/);
  if (!unionMatch) {
    throw new Error('Could not locate SettlementErrorCode union in errors.ts');
  }
  const codes = [...unionMatch[1].matchAll(/'([A-Z0-9_]+)'/g)].map((m) => m[1]);

  const statusBlockMatch = sourceText.match(/const\s+STATUS_BY_CODE[\s\S]*?=\s*\{([\s\S]*?)\};/);
  if (!statusBlockMatch) {
    throw new Error('Could not locate STATUS_BY_CODE map in errors.ts');
  }
  const statusByCode = new Map();
  for (const match of statusBlockMatch[1].matchAll(/([A-Z0-9_]+)\s*:\s*(\d+)/g)) {
    statusByCode.set(match[1], Number.parseInt(match[2], 10));
  }

  return { codes, statusByCode };
}

/**
 * Diagnoses a failed-transaction fixture using the settlement recovery matrix.
 */
export function diagnoseFailedTransaction(fixture, matrix) {
  const code = fixture?.observedError?.code;
  const entry = matrix.entries.find((item) => item.code === code);
  if (!entry) {
    return {
      ok: false,
      fixtureId: fixture?.fixtureId ?? 'unknown',
      error: `No recovery matrix entry found for code "${String(code)}"`,
    };
  }

  const requiresProviderOrResolver =
    entry.intervention === 'provider_intervention' || entry.intervention === 'resolver_intervention';

  return {
    ok: true,
    fixtureId: fixture.fixtureId,
    title: fixture.title,
    code: entry.code,
    httpStatus: entry.httpStatus,
    actor: entry.actor,
    intervention: entry.intervention,
    retryable: entry.retryable,
    fundsMoved: entry.fundsMoved,
    requiresProviderOrResolver,
    safeAction: entry.safeAction,
    expectedEffect: entry.expectedEffect,
    sourceModule: entry.sourceModule,
  };
}

/**
 * Runs all consistency, parity, fixture-diagnosis, link, and secret-hygiene checks.
 */
export function validateSettlementRecoveryMatrix(repoRoot = repoRootFromModule()) {
  const errors = [];

  const errorsTsPath = path.join(repoRoot, ERRORS_TS_REL);
  const matrixJsonPath = path.join(repoRoot, MATRIX_JSON_REL);
  const matrixMdPath = path.join(repoRoot, MATRIX_MD_REL);

  if (!fs.existsSync(errorsTsPath)) errors.push(`Missing ${ERRORS_TS_REL}`);
  if (!fs.existsSync(matrixJsonPath)) errors.push(`Missing ${MATRIX_JSON_REL}`);
  if (!fs.existsSync(matrixMdPath)) errors.push(`Missing ${MATRIX_MD_REL}`);
  if (errors.length > 0) {
    return { ok: false, errors, diagnoses: [], codeCount: 0 };
  }

  const errorsSource = fs.readFileSync(errorsTsPath, 'utf8');
  const matrixJsonRaw = fs.readFileSync(matrixJsonPath, 'utf8');
  const matrixMd = fs.readFileSync(matrixMdPath, 'utf8');

  // Secret hygiene check on both artifacts
  for (const [label, content] of [
    [MATRIX_JSON_REL, matrixJsonRaw],
    [MATRIX_MD_REL, matrixMd],
  ]) {
    for (const { name, pattern } of SECRET_PATTERNS) {
      if (pattern.test(content)) {
        errors.push(`Secret hygiene violation in ${label}: matched ${name}`);
      }
    }
  }

  const { codes, statusByCode } = parseSettlementErrorsSource(errorsSource);
  const matrix = JSON.parse(matrixJsonRaw);

  if (!Array.isArray(matrix.entries)) {
    errors.push(`${MATRIX_JSON_REL} must contain an "entries" array`);
    return { ok: false, errors, diagnoses: [], codeCount: codes.length };
  }

  const jsonByCode = new Map();
  for (const entry of matrix.entries) {
    if (jsonByCode.has(entry.code)) {
      errors.push(`Duplicate entry in ${MATRIX_JSON_REL}: ${entry.code}`);
    }
    jsonByCode.set(entry.code, entry);

    if (!VALID_INTERVENTIONS.has(entry.intervention)) {
      errors.push(`Invalid intervention tier "${entry.intervention}" for ${entry.code}`);
    }
    for (const field of ['actor', 'safeAction', 'expectedEffect', 'sourceModule']) {
      if (typeof entry[field] !== 'string' || entry[field].trim().length === 0) {
        errors.push(`Missing or empty "${field}" for ${entry.code}`);
      }
    }
    if (entry.sourceModule && !fs.existsSync(path.join(repoRoot, entry.sourceModule))) {
      errors.push(`Referenced sourceModule does not exist for ${entry.code}: ${entry.sourceModule}`);
    }
  }

  // Exact parity against packages/settlement/src/errors.ts
  const sourceCodeSet = new Set(codes);
  for (const code of codes) {
    const entry = jsonByCode.get(code);
    if (!entry) {
      errors.push(`SettlementErrorCode "${code}" is missing from ${MATRIX_JSON_REL}`);
      continue;
    }
    const expectedStatus = statusByCode.get(code);
    if (entry.httpStatus !== expectedStatus) {
      errors.push(
        `HTTP status mismatch for ${code}: errors.ts=${expectedStatus}, matrix=${entry.httpStatus}`,
      );
    }
    if (!matrixMd.includes(`\`${code}\``)) {
      errors.push(`SettlementErrorCode "${code}" is missing from ${MATRIX_MD_REL}`);
    }
  }

  for (const code of jsonByCode.keys()) {
    if (!sourceCodeSet.has(code)) {
      errors.push(`Unknown code "${code}" in ${MATRIX_JSON_REL} not present in ${ERRORS_TS_REL}`);
    }
  }

  // Check relative markdown links in MATRIX_MD_REL
  const mdDir = path.dirname(matrixMdPath);
  for (const match of matrixMd.matchAll(/\[[^\]]+\]\(([^)#]+)(?:#[^)]+)?\)/g)) {
    const target = match[1].trim();
    if (target.startsWith('http://') || target.startsWith('https://') || target.startsWith('mailto:')) {
      continue;
    }
    const resolved = path.resolve(mdDir, target);
    if (!fs.existsSync(resolved)) {
      errors.push(`Broken relative link in ${MATRIX_MD_REL}: ${target}`);
    }
  }

  // Validate all five supplied failed-transaction fixtures
  const fixtures = Array.isArray(matrix.failedTransactionFixtures)
    ? matrix.failedTransactionFixtures
    : [];
  if (fixtures.length < 5) {
    errors.push(`Expected at least 5 failedTransactionFixtures, found ${fixtures.length}`);
  }

  const diagnoses = [];
  for (const fixture of fixtures) {
    if (!matrixMd.includes(`\`${fixture.fixtureId}\``)) {
      errors.push(`Fixture "${fixture.fixtureId}" is not documented in ${MATRIX_MD_REL}`);
    }
    const diagnosis = diagnoseFailedTransaction(fixture, matrix);
    diagnoses.push(diagnosis);
    if (!diagnosis.ok) {
      errors.push(diagnosis.error);
      continue;
    }
    const expected = fixture.expectedDiagnosis;
    if (diagnosis.httpStatus !== fixture.observedError.status) {
      errors.push(
        `Fixture ${fixture.fixtureId} observed status ${fixture.observedError.status} != matrix status ${diagnosis.httpStatus}`,
      );
    }
    for (const key of ['actor', 'intervention', 'retryable', 'fundsMoved', 'requiresProviderOrResolver']) {
      if (diagnosis[key] !== expected[key]) {
        errors.push(
          `Fixture ${fixture.fixtureId} diagnosis mismatch for "${key}": expected=${String(expected[key])}, got=${String(diagnosis[key])}`,
        );
      }
    }
  }

  return {
    ok: errors.length === 0,
    errors,
    diagnoses,
    codeCount: codes.length,
    providerCases: matrix.entries.filter((e) => e.intervention === 'provider_intervention').length,
    resolverCases: matrix.entries.filter((e) => e.intervention === 'resolver_intervention').length,
  };
}

function main() {
  const command = process.argv[2] ?? 'check';
  const result = validateSettlementRecoveryMatrix();

  if (command === 'diagnose') {
    for (const d of result.diagnoses) {
      if (!d.ok) {
        console.error(`[FAIL] ${d.fixtureId}: ${d.error}`);
        continue;
      }
      console.log(
        `${d.fixtureId} | ${d.code} (${d.httpStatus}) | actor=${d.actor} | intervention=${d.intervention} | provider/resolver=${d.requiresProviderOrResolver ? 'YES' : 'no'}`,
      );
      console.log(`  Safe action:     ${d.safeAction}`);
      console.log(`  Expected effect: ${d.expectedEffect}`);
    }
    if (!result.ok) {
      console.error('\nValidation errors:');
      for (const err of result.errors) console.error(`  - ${err}`);
      process.exit(1);
    }
    return;
  }

  if (command === 'check') {
    if (!result.ok) {
      console.error('Settlement failure & recovery matrix check FAILED:');
      for (const err of result.errors) console.error(`  - ${err}`);
      process.exit(1);
    }
    console.log(
      `PASS: ${result.codeCount}/${result.codeCount} SettlementErrorCode entries verified ` +
        `(${result.providerCases} provider-intervention, ${result.resolverCases} resolver-intervention), ` +
        `${result.diagnoses.length} failed-transaction fixtures diagnosed cleanly.`,
    );
    return;
  }

  console.error(`Unknown command "${command}". Expected "check" or "diagnose".`);
  process.exit(2);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
