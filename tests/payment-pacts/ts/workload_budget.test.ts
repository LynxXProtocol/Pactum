import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  BudgetConfigError,
  SecretMaterialError,
  assertPrivacySafePayload,
  computeLatencySummary,
  evaluateWorkloadBudget,
  formatWorkloadReportMarkdown,
  validateBudgetPolicy,
  type WorkloadBudgetPolicy,
  type WorkloadMeasurement,
} from './workload_budget.ts';
import { runPilotWorkloadMeasurement } from './pilot_harness.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const POLICY_PATH = path.resolve(__dirname, '..', 'workload-budget.config.json');

function loadPolicy(): WorkloadBudgetPolicy {
  return validateBudgetPolicy(JSON.parse(fs.readFileSync(POLICY_PATH, 'utf8')));
}

function cloneMeasurement(m: WorkloadMeasurement): WorkloadMeasurement {
  return JSON.parse(JSON.stringify(m)) as WorkloadMeasurement;
}

describe('Payment Pacts workload and resource budget checks (PACT-140 / #464)', () => {
  let cachedPolicy: WorkloadBudgetPolicy | undefined;
  let cachedMeasurement: WorkloadMeasurement | undefined;

  async function getBaseline(): Promise<{
    policy: WorkloadBudgetPolicy;
    measurement: WorkloadMeasurement;
  }> {
    if (!cachedPolicy) cachedPolicy = loadPolicy();
    if (!cachedMeasurement)
      cachedMeasurement = await runPilotWorkloadMeasurement(cachedPolicy, 'test-suite');
    return { policy: cachedPolicy, measurement: cloneMeasurement(cachedMeasurement) };
  }

  it('replaces unverified 10k-rps claims with measured pilot limits across all 5 domains', async () => {
    const { policy, measurement } = await getBaseline();

    assert.equal(policy.legacyClaimReplaced.unverifiedRps, 10_000);
    assert.ok(policy.budgets.apiLatency.readFlow.targetRps < 10_000);
    assert.ok(policy.budgets.apiLatency.writeFlow.targetRps < 10_000);

    const report = evaluateWorkloadBudget(measurement, policy);
    assert.equal(report.ok, true, `unexpected violations: ${JSON.stringify(report.violations)}`);
    assert.equal(report.violations.length, 0);
    assert.equal(report.summary.checkedDomains, 5);
    assert.equal(report.measurement.apiLatency.readFlow.errorCount, 0);
    assert.equal(report.measurement.apiLatency.writeFlow.errorCount, 0);

    // Saturation probe must shed excess load with HTTP 429 + Retry-After and 0 HTTP 5xx.
    assert.ok(report.measurement.saturationAndDegradation.rateLimit429Count > 0);
    assert.equal(report.measurement.saturationAndDegradation.rateLimitHasRetryAfter, true);
    assert.equal(report.measurement.saturationAndDegradation.saturationError5xxCount, 0);
    assert.equal(report.measurement.saturationAndDegradation.sponsorshipExhaustedStatus, 402);
    assert.equal(
      report.measurement.saturationAndDegradation.sponsorshipExhaustedCode,
      'SPONSORSHIP_EXHAUSTED',
    );
    assert.equal(report.measurement.saturationAndDegradation.sponsorshipSelfPayAvailable, true);
    assert.equal(report.measurement.saturationAndDegradation.zkAbortErrorCode, 'CANCELLED');

    const markdown = formatWorkloadReportMarkdown(report);
    assert.match(markdown, /Result:\*\* PASS/);
    assert.match(markdown, /10000 req\/s/);
    assertPrivacySafePayload(report);
  });

  it('computes deterministic latency percentiles and fails closed on empty/invalid samples', () => {
    const summary = computeLatencySummary([10, 2, 8, 4, 6, 1, 9, 3, 7, 5], 500, 0);
    assert.equal(summary.count, 10);
    assert.equal(summary.minMs, 1);
    assert.equal(summary.p50Ms, 5);
    assert.equal(summary.p95Ms, 10);
    assert.equal(summary.p99Ms, 10);
    assert.equal(summary.maxMs, 10);
    assert.equal(summary.achievedRps, 20);
    assert.equal(summary.errorRate, 0);

    assert.throws(() => computeLatencySummary([], 100), BudgetConfigError);
    assert.throws(() => computeLatencySummary([-1], 100), BudgetConfigError);
    assert.throws(() => computeLatencySummary([1], 0), BudgetConfigError);
  });

  it('flags API latency and throughput violations explicitly', async () => {
    const { policy, measurement } = await getBaseline();
    measurement.apiLatency.readFlow.p95Ms = policy.budgets.apiLatency.readFlow.maxP95Ms + 10;
    measurement.apiLatency.writeFlow.achievedRps = 1;

    const report = evaluateWorkloadBudget(measurement, policy);
    assert.equal(report.ok, false);
    assert.ok(
      report.violations.some((v) => v.domain === 'apiLatency' && v.metric === 'readFlow.p95Ms'),
    );
    assert.ok(
      report.violations.some(
        (v) => v.domain === 'apiLatency' && v.metric === 'writeFlow.achievedRps',
      ),
    );
  });

  it('flags provider quota and sponsorship cap overruns', async () => {
    const { policy, measurement } = await getBaseline();
    measurement.providerQuotas.sponsorshipStroopsPerMonth =
      policy.budgets.providerQuotas.sponsorshipMaxStroopsPerMonth + 1;
    measurement.providerQuotas.sorobanRpcObservedRps =
      policy.budgets.providerQuotas.sorobanRpcMaxRps + 5;

    const report = evaluateWorkloadBudget(measurement, policy);
    assert.equal(report.ok, false);
    assert.ok(
      report.violations.some(
        (v) => v.domain === 'providerQuotas' && v.metric === 'sponsorshipStroopsPerMonth',
      ),
    );
    assert.ok(
      report.violations.some(
        (v) => v.domain === 'providerQuotas' && v.metric === 'sorobanRpcObservedRps',
      ),
    );
  });

  it('flags contract resource budget overruns and missing operations', async () => {
    const { policy, measurement } = await getBaseline();
    measurement.contractResources.operations.create_commitment!.cpuInstructions =
      policy.budgets.contractResources.operations.create_commitment!.maxCpuInstructions + 1;
    measurement.contractResources.operations.attest!.writeBytes =
      policy.budgets.contractResources.operations.attest!.maxWriteBytes + 1;
    delete measurement.contractResources.operations.resolve_dispute;

    const report = evaluateWorkloadBudget(measurement, policy);
    assert.equal(report.ok, false);
    assert.ok(
      report.violations.some(
        (v) =>
          v.domain === 'contractResources' &&
          v.metric === 'operations.create_commitment.cpuInstructions',
      ),
    );
    assert.ok(
      report.violations.some(
        (v) => v.domain === 'contractResources' && v.metric === 'operations.attest.writeBytes',
      ),
    );
    assert.ok(
      report.violations.some(
        (v) => v.domain === 'contractResources' && v.metric === 'operations.resolve_dispute',
      ),
    );
  });

  it('flags browser responsiveness, DOM virtualization, and ZK artifact budget overruns', async () => {
    const { policy, measurement } = await getBaseline();
    measurement.browserResponsiveness.typingValidationP95Ms = 24;
    measurement.browserResponsiveness.virtualizedDomRows = 120;
    measurement.browserResponsiveness.zkWasmBytes =
      policy.budgets.browserResponsiveness.zkLocalProofMaxWasmBytes + 1024;

    const report = evaluateWorkloadBudget(measurement, policy);
    assert.equal(report.ok, false);
    assert.ok(
      report.violations.some(
        (v) => v.domain === 'browserResponsiveness' && v.metric === 'typingValidationP95Ms',
      ),
    );
    assert.ok(
      report.violations.some(
        (v) => v.domain === 'browserResponsiveness' && v.metric === 'virtualizedDomRows',
      ),
    );
    assert.ok(
      report.violations.some(
        (v) => v.domain === 'browserResponsiveness' && v.metric === 'zkWasmBytes',
      ),
    );
  });

  it('flags silent saturation or missing graceful degradation contracts', async () => {
    const { policy, measurement } = await getBaseline();
    measurement.saturationAndDegradation.rateLimit429Count = 0;
    measurement.saturationAndDegradation.sponsorshipExhaustedStatus = 500;
    measurement.saturationAndDegradation.sponsorshipSelfPayAvailable = false;
    measurement.saturationAndDegradation.indexerCommittedInSingleSync = 120;
    measurement.saturationAndDegradation.zkAbortErrorCode = 'PROVER_FAILED';

    const report = evaluateWorkloadBudget(measurement, policy);
    assert.equal(report.ok, false);
    const metrics = new Set(report.violations.map((v) => v.metric));
    assert.equal(metrics.has('rateLimit429'), true);
    assert.equal(metrics.has('sponsorshipExhaustionContract'), true);
    assert.equal(metrics.has('indexerBoundedBatch'), true);
    assert.equal(metrics.has('zkAbortCancellation'), true);
  });

  it('fails closed on non-testnet policy, malformed metrics, and secret material', async () => {
    const { policy, measurement } = await getBaseline();

    assert.throws(() => validateBudgetPolicy({ ...policy, network: 'mainnet' }), BudgetConfigError);
    assert.throws(
      () =>
        evaluateWorkloadBudget(
          {
            ...measurement,
            providerQuotas: { ...measurement.providerQuotas, sorobanRpcObservedRps: Number.NaN },
          },
          policy,
        ),
      BudgetConfigError,
    );

    // Reject Stellar S... secret key anywhere in report or environment metadata.
    const fakeSecret = `S${'A'.repeat(55)}`;
    assert.throws(
      () => evaluateWorkloadBudget({ ...measurement, environment: `bad-${fakeSecret}` }, policy),
      SecretMaterialError,
    );
    assert.throws(
      () => assertPrivacySafePayload({ nested: { privateKey: 'not-allowed' } }),
      SecretMaterialError,
    );
  });
});
