/**
 * Payment Pacts Workload & Resource Budget Evaluator (PACT-140 / #464).
 *
 * Replaces unverified 10k-rps claims with measurable pilot limits across:
 *   1. API latency & throughput (read/write user flows)
 *   2. Provider quotas (API rate limit, fee sponsorship, Soroban RPC, indexer batch)
 *   3. Contract resources (Soroban CPU instructions, memory, ledger write bytes, fees)
 *   4. Browser responsiveness (AST validation, flow state transitions, inbox slice, ZK worker)
 *   5. Saturation & graceful degradation behavior (bounded 429/402/failover/abort)
 *
 * Dependency-free (Node built-ins only) and privacy-safe: rejects any Stellar
 * secret seed, token/credential field, or private agreement payload.
 */

export const WORKLOAD_BUDGET_SCHEMA_VERSION = 1 as const;

const STELLAR_SECRET_RE = /\bS[A-Z2-7]{55}\b/;
const FORBIDDEN_KEY_NAMES = new Set([
  'secret',
  'secretkey',
  'seed',
  'seedphrase',
  'mnemonic',
  'privatekey',
  'password',
  'accesstoken',
  'refreshtoken',
  'apikey',
  'authorization',
  'agreementtext',
  'privatesummary',
]);

export class BudgetConfigError extends Error {
  readonly code = 'BUDGET_CONFIG_ERROR';
  constructor(message: string) {
    super(message);
    this.name = 'BudgetConfigError';
  }
}

export class SecretMaterialError extends Error {
  readonly code = 'SECRET_MATERIAL_DETECTED';
  constructor(message: string) {
    super(message);
    this.name = 'SecretMaterialError';
  }
}

export interface ApiFlowBudget {
  targetRps: number;
  maxP95Ms: number;
  maxP99Ms: number;
  maxErrorRate: number;
}

export interface ContractOperationBudget {
  maxCpuInstructions: number;
  maxMemBytes: number;
  maxWriteBytes: number;
  maxFeeStroops: number;
}

export interface WorkloadBudgetPolicy {
  schemaVersion: number;
  policyId: string;
  network: 'testnet' | 'futurenet';
  legacyClaimReplaced: {
    unverifiedRps: number;
    unverifiedP99Ms: number;
    sources: string[];
    reason: string;
  };
  pilotLoadProfile: {
    activePacts: number;
    sustainedApiRps: number;
    burstProbeRps: number;
    saturationProbeRps: number;
    concurrency: number;
    sampleRequestsPerFlow: number;
  };
  budgets: {
    apiLatency: {
      readFlow: ApiFlowBudget;
      writeFlow: ApiFlowBudget;
    };
    providerQuotas: {
      apiReadRpmPerActor: number;
      apiWriteRpmPerActor: number;
      sponsorshipMaxTxPerDay: number;
      sponsorshipMaxTxPerMonth: number;
      sponsorshipMaxStroopsPerMonth: number;
      sorobanRpcMaxRps: number;
      sorobanRpcMaxRetriesPerCall: number;
      indexerMaxBatchLedgersPerSync: number;
      maxActivePacts: number;
    };
    contractResources: {
      sorobanTxMaxCpuInstructions: number;
      sorobanTxMaxMemBytes: number;
      operations: Record<string, ContractOperationBudget>;
    };
    browserResponsiveness: {
      typingValidationMaxP95Ms: number;
      flowTransitionMaxP95Ms: number;
      inboxSliceMaxP95Ms: number;
      inboxMaxPageSize: number;
      virtualizedMaxDomRows: number;
      zkLocalProofMaxManifestBytes: number;
      zkLocalProofMaxWasmBytes: number;
      zkLocalProofMaxZkeyBytes: number;
      zkLocalProofMaxStagePrepP95Ms: number;
    };
  };
  saturationAndDegradation: {
    requireRateLimit429WithRetryAfter: boolean;
    requireSponsorship402WithSelfPay: boolean;
    requireRpcFailoverOn429OrTimeout: boolean;
    requireIndexerBoundedBatchUnderBacklog: boolean;
    requireZkAbortCancellation: boolean;
    maxSaturationP99Ms: number;
    maxSaturationErrorRate5xx: number;
  };
}

export interface LatencySummary {
  count: number;
  minMs: number;
  p50Ms: number;
  p95Ms: number;
  p99Ms: number;
  maxMs: number;
  meanMs: number;
  achievedRps: number;
  errorCount: number;
  errorRate: number;
}

export interface ContractOperationMeasurement {
  cpuInstructions: number;
  memBytes: number;
  writeBytes: number;
  feeStroops: number;
  source: string;
}

export interface WorkloadMeasurement {
  network: 'testnet' | 'futurenet';
  environment: string;
  apiLatency: {
    readFlow: LatencySummary;
    writeFlow: LatencySummary;
  };
  providerQuotas: {
    apiReadRpmConfigured: number;
    apiWriteRpmConfigured: number;
    sponsorshipTxPerDay: number;
    sponsorshipTxPerMonth: number;
    sponsorshipStroopsPerMonth: number;
    sorobanRpcObservedRps: number;
    sorobanRpcMaxRetriesObserved: number;
    indexerBatchLedgersObserved: number;
    activePacts: number;
  };
  contractResources: {
    operations: Record<string, ContractOperationMeasurement>;
  };
  browserResponsiveness: {
    typingValidationP95Ms: number;
    flowTransitionP95Ms: number;
    inboxSliceP95Ms: number;
    inboxPageSize: number;
    virtualizedDomRows: number;
    zkManifestBytes: number;
    zkWasmBytes: number;
    zkZkeyBytes: number;
    zkStagePrepP95Ms: number;
  };
  saturationAndDegradation: {
    saturationProbeRps: number;
    saturationP99Ms: number;
    saturationError5xxCount: number;
    saturationTotalRequests: number;
    rateLimit429Count: number;
    rateLimitHasRetryAfter: boolean;
    sponsorshipExhaustedStatus: number;
    sponsorshipExhaustedCode: string;
    sponsorshipSelfPayAvailable: boolean;
    rpcFailoverSucceeded: boolean;
    rpcExhaustedErrorSurfaced: boolean;
    indexerBacklogLedgersAvailable: number;
    indexerCommittedInSingleSync: number;
    zkAbortErrorCode: string;
  };
}

export interface BudgetViolation {
  domain:
    | 'apiLatency'
    | 'providerQuotas'
    | 'contractResources'
    | 'browserResponsiveness'
    | 'saturationAndDegradation';
  metric: string;
  observed: number | string | boolean;
  limit: number | string | boolean;
  unit: string;
  message: string;
}

export interface WorkloadBudgetReport {
  schemaVersion: number;
  policyId: string;
  network: 'testnet' | 'futurenet';
  environment: string;
  ok: boolean;
  legacyClaimReplaced: WorkloadBudgetPolicy['legacyClaimReplaced'];
  summary: {
    checkedDomains: 5;
    violationCount: number;
    apiReadP95Ms: number;
    apiReadRps: number;
    apiWriteP95Ms: number;
    apiWriteRps: number;
    saturationP99Ms: number;
    rateLimit429Count: number;
    typingValidationP95Ms: number;
    flowTransitionP95Ms: number;
    inboxSliceP95Ms: number;
    zkStagePrepP95Ms: number;
  };
  headroom: {
    sponsorshipStroopsRatio: number;
    activePactsRatio: number;
    maxContractCpuRatio: number;
    typingBudgetRatio: number;
  };
  violations: BudgetViolation[];
  measurement: WorkloadMeasurement;
}

function assertNonNegativeFinite(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw new BudgetConfigError(`${label} must be a non-negative finite number`);
  }
  return value;
}

function assertPositiveFinite(value: unknown, label: string): number {
  const n = assertNonNegativeFinite(value, label);
  if (n <= 0) {
    throw new BudgetConfigError(`${label} must be greater than 0`);
  }
  return n;
}

function round(n: number, digits = 3): number {
  const factor = 10 ** digits;
  return Math.round(n * factor) / factor;
}

/**
 * Recursively scans an arbitrary payload for Stellar secret seeds (`S...`),
 * forbidden credential/private-agreement field names, or malformed structures.
 */
export function assertPrivacySafePayload(value: unknown, path = 'root'): void {
  if (value === null || value === undefined) return;
  if (typeof value === 'string') {
    if (STELLAR_SECRET_RE.test(value)) {
      throw new SecretMaterialError(`Stellar secret seed pattern detected at ${path}`);
    }
    return;
  }
  if (typeof value === 'number' || typeof value === 'boolean') return;
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      assertPrivacySafePayload(value[i], `${path}[${i}]`);
    }
    return;
  }
  if (typeof value === 'object') {
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      const normalized = key.toLowerCase().replace(/[^a-z0-9]/g, '');
      if (FORBIDDEN_KEY_NAMES.has(normalized)) {
        throw new SecretMaterialError(`Forbidden sensitive key "${key}" detected at ${path}`);
      }
      assertPrivacySafePayload(entry, `${path}.${key}`);
    }
  }
}

/**
 * Computes deterministic latency percentiles and throughput from measured sample durations (ms).
 */
export function computeLatencySummary(
  samplesMs: readonly number[],
  totalElapsedMs: number,
  errorCount = 0,
): LatencySummary {
  if (!Array.isArray(samplesMs) || samplesMs.length === 0) {
    throw new BudgetConfigError('samplesMs must be a non-empty array');
  }
  assertPositiveFinite(totalElapsedMs, 'totalElapsedMs');
  assertNonNegativeFinite(errorCount, 'errorCount');

  const sorted = samplesMs
    .map((s, idx) => assertNonNegativeFinite(s, `samplesMs[${idx}]`))
    .sort((a, b) => a - b);
  const count = sorted.length;
  const sum = sorted.reduce((acc, v) => acc + v, 0);

  const percentile = (p: number): number => {
    const idx = Math.min(count - 1, Math.max(0, Math.ceil(count * p) - 1));
    return sorted[idx]!;
  };

  return {
    count,
    minMs: round(sorted[0]!),
    p50Ms: round(percentile(0.5)),
    p95Ms: round(percentile(0.95)),
    p99Ms: round(percentile(0.99)),
    maxMs: round(sorted[count - 1]!),
    meanMs: round(sum / count),
    achievedRps: round((count * 1000) / totalElapsedMs, 2),
    errorCount,
    errorRate: round(errorCount / count, 6),
  };
}

export function validateBudgetPolicy(raw: unknown): WorkloadBudgetPolicy {
  if (!raw || typeof raw !== 'object') {
    throw new BudgetConfigError('Workload budget policy must be a JSON object');
  }
  assertPrivacySafePayload(raw, 'policy');

  const policy = raw as WorkloadBudgetPolicy;
  if (policy.schemaVersion !== WORKLOAD_BUDGET_SCHEMA_VERSION) {
    throw new BudgetConfigError(
      `Unsupported workload budget schemaVersion: ${String(policy.schemaVersion)}`,
    );
  }
  if (policy.network !== 'testnet' && policy.network !== 'futurenet') {
    throw new BudgetConfigError(
      `Workload budget policy must target testnet or futurenet (got ${String(policy.network)})`,
    );
  }
  if (
    !policy.budgets?.apiLatency ||
    !policy.budgets?.providerQuotas ||
    !policy.budgets?.contractResources ||
    !policy.budgets?.browserResponsiveness
  ) {
    throw new BudgetConfigError('Policy is missing one or more required budget sections');
  }

  const { readFlow, writeFlow } = policy.budgets.apiLatency;
  for (const [name, flow] of [
    ['readFlow', readFlow],
    ['writeFlow', writeFlow],
  ] as const) {
    assertPositiveFinite(flow?.targetRps, `budgets.apiLatency.${name}.targetRps`);
    assertPositiveFinite(flow?.maxP95Ms, `budgets.apiLatency.${name}.maxP95Ms`);
    assertPositiveFinite(flow?.maxP99Ms, `budgets.apiLatency.${name}.maxP99Ms`);
    assertNonNegativeFinite(flow?.maxErrorRate, `budgets.apiLatency.${name}.maxErrorRate`);
  }

  const pq = policy.budgets.providerQuotas;
  assertPositiveFinite(pq.apiReadRpmPerActor, 'budgets.providerQuotas.apiReadRpmPerActor');
  assertPositiveFinite(pq.apiWriteRpmPerActor, 'budgets.providerQuotas.apiWriteRpmPerActor');
  assertPositiveFinite(pq.sponsorshipMaxTxPerDay, 'budgets.providerQuotas.sponsorshipMaxTxPerDay');
  assertPositiveFinite(
    pq.sponsorshipMaxTxPerMonth,
    'budgets.providerQuotas.sponsorshipMaxTxPerMonth',
  );
  assertPositiveFinite(
    pq.sponsorshipMaxStroopsPerMonth,
    'budgets.providerQuotas.sponsorshipMaxStroopsPerMonth',
  );
  assertPositiveFinite(pq.sorobanRpcMaxRps, 'budgets.providerQuotas.sorobanRpcMaxRps');
  assertPositiveFinite(
    pq.sorobanRpcMaxRetriesPerCall,
    'budgets.providerQuotas.sorobanRpcMaxRetriesPerCall',
  );
  assertPositiveFinite(
    pq.indexerMaxBatchLedgersPerSync,
    'budgets.providerQuotas.indexerMaxBatchLedgersPerSync',
  );
  assertPositiveFinite(pq.maxActivePacts, 'budgets.providerQuotas.maxActivePacts');

  const cr = policy.budgets.contractResources;
  assertPositiveFinite(
    cr.sorobanTxMaxCpuInstructions,
    'budgets.contractResources.sorobanTxMaxCpuInstructions',
  );
  assertPositiveFinite(cr.sorobanTxMaxMemBytes, 'budgets.contractResources.sorobanTxMaxMemBytes');
  const ops = Object.entries(cr.operations ?? {});
  if (ops.length === 0) {
    throw new BudgetConfigError(
      'budgets.contractResources.operations must define at least one operation',
    );
  }
  for (const [opName, op] of ops) {
    assertPositiveFinite(op.maxCpuInstructions, `operations.${opName}.maxCpuInstructions`);
    assertPositiveFinite(op.maxMemBytes, `operations.${opName}.maxMemBytes`);
    assertPositiveFinite(op.maxWriteBytes, `operations.${opName}.maxWriteBytes`);
    assertPositiveFinite(op.maxFeeStroops, `operations.${opName}.maxFeeStroops`);
  }

  const br = policy.budgets.browserResponsiveness;
  assertPositiveFinite(
    br.typingValidationMaxP95Ms,
    'budgets.browserResponsiveness.typingValidationMaxP95Ms',
  );
  assertPositiveFinite(
    br.flowTransitionMaxP95Ms,
    'budgets.browserResponsiveness.flowTransitionMaxP95Ms',
  );
  assertPositiveFinite(br.inboxSliceMaxP95Ms, 'budgets.browserResponsiveness.inboxSliceMaxP95Ms');
  assertPositiveFinite(br.inboxMaxPageSize, 'budgets.browserResponsiveness.inboxMaxPageSize');
  assertPositiveFinite(
    br.virtualizedMaxDomRows,
    'budgets.browserResponsiveness.virtualizedMaxDomRows',
  );
  assertPositiveFinite(
    br.zkLocalProofMaxManifestBytes,
    'budgets.browserResponsiveness.zkLocalProofMaxManifestBytes',
  );
  assertPositiveFinite(
    br.zkLocalProofMaxWasmBytes,
    'budgets.browserResponsiveness.zkLocalProofMaxWasmBytes',
  );
  assertPositiveFinite(
    br.zkLocalProofMaxZkeyBytes,
    'budgets.browserResponsiveness.zkLocalProofMaxZkeyBytes',
  );
  assertPositiveFinite(
    br.zkLocalProofMaxStagePrepP95Ms,
    'budgets.browserResponsiveness.zkLocalProofMaxStagePrepP95Ms',
  );

  assertPositiveFinite(
    policy.saturationAndDegradation?.maxSaturationP99Ms,
    'saturationAndDegradation.maxSaturationP99Ms',
  );
  assertNonNegativeFinite(
    policy.saturationAndDegradation?.maxSaturationErrorRate5xx,
    'saturationAndDegradation.maxSaturationErrorRate5xx',
  );

  return policy;
}

function validateLatencySummary(summary: LatencySummary, label: string): void {
  assertPositiveFinite(summary.count, `${label}.count`);
  assertNonNegativeFinite(summary.minMs, `${label}.minMs`);
  assertNonNegativeFinite(summary.p50Ms, `${label}.p50Ms`);
  assertNonNegativeFinite(summary.p95Ms, `${label}.p95Ms`);
  assertNonNegativeFinite(summary.p99Ms, `${label}.p99Ms`);
  assertNonNegativeFinite(summary.maxMs, `${label}.maxMs`);
  assertNonNegativeFinite(summary.achievedRps, `${label}.achievedRps`);
  assertNonNegativeFinite(summary.errorCount, `${label}.errorCount`);
  assertNonNegativeFinite(summary.errorRate, `${label}.errorRate`);
}

export function evaluateWorkloadBudget(
  measurement: WorkloadMeasurement,
  rawPolicy: WorkloadBudgetPolicy,
): WorkloadBudgetReport {
  const policy = validateBudgetPolicy(rawPolicy);
  assertPrivacySafePayload(measurement, 'measurement');

  if (measurement.network !== policy.network) {
    throw new BudgetConfigError(
      `Measurement network (${measurement.network}) does not match policy network (${policy.network})`,
    );
  }
  validateLatencySummary(measurement.apiLatency.readFlow, 'measurement.apiLatency.readFlow');
  validateLatencySummary(measurement.apiLatency.writeFlow, 'measurement.apiLatency.writeFlow');

  const violations: BudgetViolation[] = [];

  // 1. API Latency & Pilot Throughput
  for (const [flowName, observed, budget] of [
    ['readFlow', measurement.apiLatency.readFlow, policy.budgets.apiLatency.readFlow],
    ['writeFlow', measurement.apiLatency.writeFlow, policy.budgets.apiLatency.writeFlow],
  ] as const) {
    if (observed.achievedRps < budget.targetRps) {
      violations.push({
        domain: 'apiLatency',
        metric: `${flowName}.achievedRps`,
        observed: observed.achievedRps,
        limit: budget.targetRps,
        unit: 'rps',
        message: `${flowName} achieved ${observed.achievedRps} rps, below pilot target ${budget.targetRps} rps`,
      });
    }
    if (observed.p95Ms > budget.maxP95Ms) {
      violations.push({
        domain: 'apiLatency',
        metric: `${flowName}.p95Ms`,
        observed: observed.p95Ms,
        limit: budget.maxP95Ms,
        unit: 'ms',
        message: `${flowName} p95 latency ${observed.p95Ms}ms exceeds pilot budget ${budget.maxP95Ms}ms`,
      });
    }
    if (observed.p99Ms > budget.maxP99Ms) {
      violations.push({
        domain: 'apiLatency',
        metric: `${flowName}.p99Ms`,
        observed: observed.p99Ms,
        limit: budget.maxP99Ms,
        unit: 'ms',
        message: `${flowName} p99 latency ${observed.p99Ms}ms exceeds pilot budget ${budget.maxP99Ms}ms`,
      });
    }
    if (observed.errorRate > budget.maxErrorRate) {
      violations.push({
        domain: 'apiLatency',
        metric: `${flowName}.errorRate`,
        observed: observed.errorRate,
        limit: budget.maxErrorRate,
        unit: 'ratio',
        message: `${flowName} error rate ${observed.errorRate} exceeds pilot budget ${budget.maxErrorRate}`,
      });
    }
  }

  // 2. Provider Quotas
  const mq = measurement.providerQuotas;
  const pq = policy.budgets.providerQuotas;
  const quotaChecks: Array<[string, number, number, string]> = [
    [
      'apiReadRpmConfigured',
      assertPositiveFinite(mq.apiReadRpmConfigured, 'apiReadRpmConfigured'),
      pq.apiReadRpmPerActor,
      'req/min',
    ],
    [
      'apiWriteRpmConfigured',
      assertPositiveFinite(mq.apiWriteRpmConfigured, 'apiWriteRpmConfigured'),
      pq.apiWriteRpmPerActor,
      'req/min',
    ],
    [
      'sponsorshipTxPerDay',
      assertNonNegativeFinite(mq.sponsorshipTxPerDay, 'sponsorshipTxPerDay'),
      pq.sponsorshipMaxTxPerDay,
      'tx/day',
    ],
    [
      'sponsorshipTxPerMonth',
      assertNonNegativeFinite(mq.sponsorshipTxPerMonth, 'sponsorshipTxPerMonth'),
      pq.sponsorshipMaxTxPerMonth,
      'tx/month',
    ],
    [
      'sponsorshipStroopsPerMonth',
      assertNonNegativeFinite(mq.sponsorshipStroopsPerMonth, 'sponsorshipStroopsPerMonth'),
      pq.sponsorshipMaxStroopsPerMonth,
      'stroops/month',
    ],
    [
      'sorobanRpcObservedRps',
      assertNonNegativeFinite(mq.sorobanRpcObservedRps, 'sorobanRpcObservedRps'),
      pq.sorobanRpcMaxRps,
      'rps',
    ],
    [
      'sorobanRpcMaxRetriesObserved',
      assertNonNegativeFinite(mq.sorobanRpcMaxRetriesObserved, 'sorobanRpcMaxRetriesObserved'),
      pq.sorobanRpcMaxRetriesPerCall,
      'retries',
    ],
    [
      'indexerBatchLedgersObserved',
      assertNonNegativeFinite(mq.indexerBatchLedgersObserved, 'indexerBatchLedgersObserved'),
      pq.indexerMaxBatchLedgersPerSync,
      'ledgers/sync',
    ],
    [
      'activePacts',
      assertNonNegativeFinite(mq.activePacts, 'activePacts'),
      pq.maxActivePacts,
      'pacts',
    ],
  ];
  for (const [metric, observed, limit, unit] of quotaChecks) {
    if (observed > limit) {
      violations.push({
        domain: 'providerQuotas',
        metric,
        observed,
        limit,
        unit,
        message: `Provider quota ${metric} (${observed} ${unit}) exceeds pilot ceiling (${limit} ${unit})`,
      });
    }
  }

  // 3. Contract Resources
  const cr = policy.budgets.contractResources;
  let maxCpuRatio = 0;
  for (const [opName, opBudget] of Object.entries(cr.operations)) {
    const measuredOp = measurement.contractResources.operations[opName];
    if (!measuredOp) {
      violations.push({
        domain: 'contractResources',
        metric: `operations.${opName}`,
        observed: 'missing',
        limit: 'present',
        unit: 'operation',
        message: `Missing contract resource measurement for required operation "${opName}"`,
      });
      continue;
    }
    const cpu = assertPositiveFinite(
      measuredOp.cpuInstructions,
      `contractResources.${opName}.cpuInstructions`,
    );
    const mem = assertPositiveFinite(measuredOp.memBytes, `contractResources.${opName}.memBytes`);
    const write = assertNonNegativeFinite(
      measuredOp.writeBytes,
      `contractResources.${opName}.writeBytes`,
    );
    const fee = assertPositiveFinite(
      measuredOp.feeStroops,
      `contractResources.${opName}.feeStroops`,
    );

    maxCpuRatio = Math.max(maxCpuRatio, cpu / cr.sorobanTxMaxCpuInstructions);

    if (cpu > opBudget.maxCpuInstructions || cpu > cr.sorobanTxMaxCpuInstructions) {
      const cap = Math.min(opBudget.maxCpuInstructions, cr.sorobanTxMaxCpuInstructions);
      violations.push({
        domain: 'contractResources',
        metric: `operations.${opName}.cpuInstructions`,
        observed: cpu,
        limit: cap,
        unit: 'instructions',
        message: `${opName} CPU instructions (${cpu}) exceed budget (${cap})`,
      });
    }
    if (mem > opBudget.maxMemBytes || mem > cr.sorobanTxMaxMemBytes) {
      const cap = Math.min(opBudget.maxMemBytes, cr.sorobanTxMaxMemBytes);
      violations.push({
        domain: 'contractResources',
        metric: `operations.${opName}.memBytes`,
        observed: mem,
        limit: cap,
        unit: 'bytes',
        message: `${opName} memory (${mem} B) exceeds budget (${cap} B)`,
      });
    }
    if (write > opBudget.maxWriteBytes) {
      violations.push({
        domain: 'contractResources',
        metric: `operations.${opName}.writeBytes`,
        observed: write,
        limit: opBudget.maxWriteBytes,
        unit: 'bytes',
        message: `${opName} ledger write bytes (${write} B) exceed budget (${opBudget.maxWriteBytes} B)`,
      });
    }
    if (fee > opBudget.maxFeeStroops) {
      violations.push({
        domain: 'contractResources',
        metric: `operations.${opName}.feeStroops`,
        observed: fee,
        limit: opBudget.maxFeeStroops,
        unit: 'stroops',
        message: `${opName} fee (${fee} stroops) exceeds pilot budget (${opBudget.maxFeeStroops} stroops)`,
      });
    }
  }

  // 4. Browser Responsiveness
  const mb = measurement.browserResponsiveness;
  const br = policy.budgets.browserResponsiveness;
  const browserChecks: Array<[string, number, number, string]> = [
    [
      'typingValidationP95Ms',
      assertNonNegativeFinite(mb.typingValidationP95Ms, 'typingValidationP95Ms'),
      br.typingValidationMaxP95Ms,
      'ms',
    ],
    [
      'flowTransitionP95Ms',
      assertNonNegativeFinite(mb.flowTransitionP95Ms, 'flowTransitionP95Ms'),
      br.flowTransitionMaxP95Ms,
      'ms',
    ],
    [
      'inboxSliceP95Ms',
      assertNonNegativeFinite(mb.inboxSliceP95Ms, 'inboxSliceP95Ms'),
      br.inboxSliceMaxP95Ms,
      'ms',
    ],
    [
      'inboxPageSize',
      assertPositiveFinite(mb.inboxPageSize, 'inboxPageSize'),
      br.inboxMaxPageSize,
      'items',
    ],
    [
      'virtualizedDomRows',
      assertNonNegativeFinite(mb.virtualizedDomRows, 'virtualizedDomRows'),
      br.virtualizedMaxDomRows,
      'nodes',
    ],
    [
      'zkManifestBytes',
      assertNonNegativeFinite(mb.zkManifestBytes, 'zkManifestBytes'),
      br.zkLocalProofMaxManifestBytes,
      'bytes',
    ],
    [
      'zkWasmBytes',
      assertNonNegativeFinite(mb.zkWasmBytes, 'zkWasmBytes'),
      br.zkLocalProofMaxWasmBytes,
      'bytes',
    ],
    [
      'zkZkeyBytes',
      assertNonNegativeFinite(mb.zkZkeyBytes, 'zkZkeyBytes'),
      br.zkLocalProofMaxZkeyBytes,
      'bytes',
    ],
    [
      'zkStagePrepP95Ms',
      assertNonNegativeFinite(mb.zkStagePrepP95Ms, 'zkStagePrepP95Ms'),
      br.zkLocalProofMaxStagePrepP95Ms,
      'ms',
    ],
  ];
  for (const [metric, observed, limit, unit] of browserChecks) {
    if (observed > limit) {
      violations.push({
        domain: 'browserResponsiveness',
        metric,
        observed,
        limit,
        unit,
        message: `Browser metric ${metric} (${observed} ${unit}) exceeds budget (${limit} ${unit})`,
      });
    }
  }

  // 5. Saturation & Graceful Degradation
  const ms = measurement.saturationAndDegradation;
  const sd = policy.saturationAndDegradation;
  assertPositiveFinite(ms.saturationTotalRequests, 'saturationTotalRequests');
  assertNonNegativeFinite(ms.saturationError5xxCount, 'saturationError5xxCount');
  assertNonNegativeFinite(ms.saturationP99Ms, 'saturationP99Ms');
  assertNonNegativeFinite(ms.rateLimit429Count, 'rateLimit429Count');

  const saturation5xxRate = ms.saturationError5xxCount / ms.saturationTotalRequests;
  if (saturation5xxRate > sd.maxSaturationErrorRate5xx) {
    violations.push({
      domain: 'saturationAndDegradation',
      metric: 'saturationError5xxRate',
      observed: round(saturation5xxRate, 6),
      limit: sd.maxSaturationErrorRate5xx,
      unit: 'ratio',
      message: `Saturation probe produced ${ms.saturationError5xxCount} HTTP 5xx errors`,
    });
  }
  if (ms.saturationP99Ms > sd.maxSaturationP99Ms) {
    violations.push({
      domain: 'saturationAndDegradation',
      metric: 'saturationP99Ms',
      observed: ms.saturationP99Ms,
      limit: sd.maxSaturationP99Ms,
      unit: 'ms',
      message: `Saturation tail latency (${ms.saturationP99Ms}ms) exceeds bounded shedding limit (${sd.maxSaturationP99Ms}ms)`,
    });
  }
  if (
    sd.requireRateLimit429WithRetryAfter &&
    (ms.rateLimit429Count === 0 || !ms.rateLimitHasRetryAfter)
  ) {
    violations.push({
      domain: 'saturationAndDegradation',
      metric: 'rateLimit429',
      observed: `count=${ms.rateLimit429Count},retryAfter=${ms.rateLimitHasRetryAfter}`,
      limit: 'count>0,retryAfter=true',
      unit: 'contract',
      message: 'API saturation did not shed excess requests with HTTP 429 and Retry-After header',
    });
  }
  if (
    sd.requireSponsorship402WithSelfPay &&
    (ms.sponsorshipExhaustedStatus !== 402 ||
      ms.sponsorshipExhaustedCode !== 'SPONSORSHIP_EXHAUSTED' ||
      !ms.sponsorshipSelfPayAvailable)
  ) {
    violations.push({
      domain: 'saturationAndDegradation',
      metric: 'sponsorshipExhaustionContract',
      observed: `${ms.sponsorshipExhaustedStatus}:${ms.sponsorshipExhaustedCode}:selfPay=${ms.sponsorshipSelfPayAvailable}`,
      limit: '402:SPONSORSHIP_EXHAUSTED:selfPay=true',
      unit: 'contract',
      message:
        'Fee sponsorship exhaustion did not return explicit 402 SPONSORSHIP_EXHAUSTED with self-pay fallback',
    });
  }
  if (
    sd.requireRpcFailoverOn429OrTimeout &&
    (!ms.rpcFailoverSucceeded || !ms.rpcExhaustedErrorSurfaced)
  ) {
    violations.push({
      domain: 'saturationAndDegradation',
      metric: 'rpcFailoverAndExhaustion',
      observed: `failover=${ms.rpcFailoverSucceeded},exhausted=${ms.rpcExhaustedErrorSurfaced}`,
      limit: 'failover=true,exhausted=true',
      unit: 'contract',
      message:
        'Soroban RPC provider saturation did not fail over cleanly or surface exhaustion explicitly',
    });
  }
  if (
    sd.requireIndexerBoundedBatchUnderBacklog &&
    (ms.indexerCommittedInSingleSync > pq.indexerMaxBatchLedgersPerSync ||
      ms.indexerCommittedInSingleSync <= 0 ||
      ms.indexerBacklogLedgersAvailable <= ms.indexerCommittedInSingleSync)
  ) {
    violations.push({
      domain: 'saturationAndDegradation',
      metric: 'indexerBoundedBatch',
      observed: `${ms.indexerCommittedInSingleSync}/${ms.indexerBacklogLedgersAvailable}`,
      limit: `<=${pq.indexerMaxBatchLedgersPerSync}`,
      unit: 'ledgers',
      message: 'Indexer did not enforce bounded batch quota under ledger backlog',
    });
  }
  if (sd.requireZkAbortCancellation && ms.zkAbortErrorCode !== 'CANCELLED') {
    violations.push({
      domain: 'saturationAndDegradation',
      metric: 'zkAbortCancellation',
      observed: ms.zkAbortErrorCode,
      limit: 'CANCELLED',
      unit: 'errorCode',
      message: 'Browser-local ZK prover did not abort cleanly with CANCELLED under cancellation',
    });
  }

  return {
    schemaVersion: WORKLOAD_BUDGET_SCHEMA_VERSION,
    policyId: policy.policyId,
    network: policy.network,
    environment: measurement.environment,
    ok: violations.length === 0,
    legacyClaimReplaced: policy.legacyClaimReplaced,
    summary: {
      checkedDomains: 5,
      violationCount: violations.length,
      apiReadP95Ms: measurement.apiLatency.readFlow.p95Ms,
      apiReadRps: measurement.apiLatency.readFlow.achievedRps,
      apiWriteP95Ms: measurement.apiLatency.writeFlow.p95Ms,
      apiWriteRps: measurement.apiLatency.writeFlow.achievedRps,
      saturationP99Ms: ms.saturationP99Ms,
      rateLimit429Count: ms.rateLimit429Count,
      typingValidationP95Ms: measurement.browserResponsiveness.typingValidationP95Ms,
      flowTransitionP95Ms: measurement.browserResponsiveness.flowTransitionP95Ms,
      inboxSliceP95Ms: measurement.browserResponsiveness.inboxSliceP95Ms,
      zkStagePrepP95Ms: measurement.browserResponsiveness.zkStagePrepP95Ms,
    },
    headroom: {
      sponsorshipStroopsRatio: round(
        mq.sponsorshipStroopsPerMonth / pq.sponsorshipMaxStroopsPerMonth,
        4,
      ),
      activePactsRatio: round(mq.activePacts / pq.maxActivePacts, 4),
      maxContractCpuRatio: round(maxCpuRatio, 4),
      typingBudgetRatio: round(
        measurement.browserResponsiveness.typingValidationP95Ms / br.typingValidationMaxP95Ms,
        4,
      ),
    },
    violations,
    measurement,
  };
}

export function formatWorkloadReportMarkdown(report: WorkloadBudgetReport): string {
  const { measurement: m, summary: s } = report;
  const lines = [
    `# Payment Pacts Pilot Workload & Resource Budget Report`,
    ``,
    `- **Policy:** \`${report.policyId}\` (v${report.schemaVersion})`,
    `- **Network:** \`${report.network}\` (${report.environment})`,
    `- **Result:** ${report.ok ? 'PASS (within measured pilot limits)' : `FAIL (${s.violationCount} violation(s))`}`,
    `- **Legacy claim replaced:** ${report.legacyClaimReplaced.unverifiedRps} req/s @ P99 < ${report.legacyClaimReplaced.unverifiedP99Ms} ms -> measured pilot targets`,
    ``,
    `## 1. API Latency & Throughput`,
    ``,
    `| Flow | Count | Achieved RPS | P50 (ms) | P95 (ms) | P99 (ms) | Error Rate |`,
    `| --- | ---: | ---: | ---: | ---: | ---: | ---: |`,
    `| Read / Inbox & Escalation | ${m.apiLatency.readFlow.count} | ${m.apiLatency.readFlow.achievedRps} | ${m.apiLatency.readFlow.p50Ms} | ${m.apiLatency.readFlow.p95Ms} | ${m.apiLatency.readFlow.p99Ms} | ${m.apiLatency.readFlow.errorRate} |`,
    `| Write / Delivery & Approval | ${m.apiLatency.writeFlow.count} | ${m.apiLatency.writeFlow.achievedRps} | ${m.apiLatency.writeFlow.p50Ms} | ${m.apiLatency.writeFlow.p95Ms} | ${m.apiLatency.writeFlow.p99Ms} | ${m.apiLatency.writeFlow.errorRate} |`,
    ``,
    `## 2. Provider Quotas`,
    ``,
    `- Read / Write API rate limits: \`${m.providerQuotas.apiReadRpmConfigured}\` / \`${m.providerQuotas.apiWriteRpmConfigured}\` req/min/actor`,
    `- Sponsorship usage: \`${m.providerQuotas.sponsorshipTxPerDay}\` tx/day, \`${m.providerQuotas.sponsorshipTxPerMonth}\` tx/month, \`${m.providerQuotas.sponsorshipStroopsPerMonth}\` stroops/month`,
    `- Soroban RPC observed RPS / max retries: \`${m.providerQuotas.sorobanRpcObservedRps}\` rps / \`${m.providerQuotas.sorobanRpcMaxRetriesObserved}\` retries`,
    `- Indexer bounded batch per sync: \`${m.providerQuotas.indexerBatchLedgersObserved}\` ledgers (active pacts: \`${m.providerQuotas.activePacts}\`)`,
    ``,
    `## 3. Contract Resources (Soroban)`,
    ``,
    `| Operation | CPU Instructions | Memory (bytes) | Write Bytes | Fee (stroops) | Source |`,
    `| --- | ---: | ---: | ---: | ---: | --- |`,
  ];

  for (const [opName, op] of Object.entries(m.contractResources.operations)) {
    lines.push(
      `| \`${opName}\` | ${op.cpuInstructions} | ${op.memBytes} | ${op.writeBytes} | ${op.feeStroops} | ${op.source} |`,
    );
  }

  lines.push(
    ``,
    `## 4. Browser Responsiveness & Local ZK`,
    ``,
    `- AST validation (50 rules): P95 \`${m.browserResponsiveness.typingValidationP95Ms} ms\` (16ms frame budget)`,
    `- Payment pact flow transitions/gates: P95 \`${m.browserResponsiveness.flowTransitionP95Ms} ms\``,
    `- Paginated inbox slice (${m.browserResponsiveness.inboxPageSize} items, ${m.browserResponsiveness.virtualizedDomRows} DOM rows): P95 \`${m.browserResponsiveness.inboxSliceP95Ms} ms\``,
    `- ZK local proof stage prep: P95 \`${m.browserResponsiveness.zkStagePrepP95Ms} ms\` (manifest ${m.browserResponsiveness.zkManifestBytes} B)`,
    ``,
    `## 5. Saturation & Graceful Degradation`,
    ``,
    `- Saturation probe (${m.saturationAndDegradation.saturationProbeRps} rps observed burst, ${m.saturationAndDegradation.saturationTotalRequests} reqs): P99 \`${m.saturationAndDegradation.saturationP99Ms} ms\`, HTTP 5xx = \`${m.saturationAndDegradation.saturationError5xxCount}\``,
    `- Rate limiter shedding: \`${m.saturationAndDegradation.rateLimit429Count}\` HTTP 429 responses (Retry-After=${m.saturationAndDegradation.rateLimitHasRetryAfter})`,
    `- Sponsorship exhaustion: HTTP ${m.saturationAndDegradation.sponsorshipExhaustedStatus} \`${m.saturationAndDegradation.sponsorshipExhaustedCode}\` (selfPayAvailable=${m.saturationAndDegradation.sponsorshipSelfPayAvailable})`,
    `- Soroban RPC failover & exhaustion: failover=${m.saturationAndDegradation.rpcFailoverSucceeded}, exhaustedError=${m.saturationAndDegradation.rpcExhaustedErrorSurfaced}`,
    `- Indexer backlog batch cap: committed \`${m.saturationAndDegradation.indexerCommittedInSingleSync}\` / \`${m.saturationAndDegradation.indexerBacklogLedgersAvailable}\` ledgers`,
    `- ZK local prover abort cancellation: \`${m.saturationAndDegradation.zkAbortErrorCode}\``,
  );

  if (report.violations.length > 0) {
    lines.push(``, `## Violations`, ``);
    for (const v of report.violations) {
      lines.push(`- [${v.domain}] \`${v.metric}\`: ${v.message}`);
    }
  }

  return `${lines.join('\n')}\n`;
}
