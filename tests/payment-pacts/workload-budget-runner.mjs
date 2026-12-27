#!/usr/bin/env node
/**
 * Payment Pacts Pilot Workload & Resource Budget CLI (PACT-140 / #464).
 *
 * Usage:
 *   node tests/payment-pacts/workload-budget-runner.mjs [--config <path>] [--format markdown|json] [--out <path>] [--check]
 *
 * Exit codes:
 *   0  Success (and all measured pilot limits + saturation checks passed when --check)
 *   1  Workload or resource budget check failed
 *   2  Invalid configuration, usage error, or secret material detected
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  BudgetConfigError,
  SecretMaterialError,
  evaluateWorkloadBudget,
  formatWorkloadReportMarkdown,
  validateBudgetPolicy,
} from './ts/workload_budget.ts';
import { runPilotWorkloadMeasurement } from './ts/pilot_harness.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_CONFIG = path.join(__dirname, 'workload-budget.config.json');

function parseArgs(argv) {
  const args = {
    config: DEFAULT_CONFIG,
    format: 'markdown',
    out: null,
    check: false,
    environment: 'local-pilot-harness',
  };
  for (let i = 2; i < argv.length; i += 1) {
    const flag = argv[i];
    if (flag === '--config') args.config = path.resolve(argv[++i] ?? '');
    else if (flag === '--format') args.format = argv[++i] ?? '';
    else if (flag === '--out') args.out = path.resolve(argv[++i] ?? '');
    else if (flag === '--env') args.environment = argv[++i] ?? 'local-pilot-harness';
    else if (flag === '--check') args.check = true;
    else if (flag === '--help' || flag === '-h') args.help = true;
    else throw new BudgetConfigError(`Unknown argument: ${flag}`);
  }
  if (args.format !== 'markdown' && args.format !== 'json') {
    throw new BudgetConfigError(`Unsupported --format "${args.format}" (expected markdown|json)`);
  }
  return args;
}

async function main() {
  const args = parseArgs(process.argv);
  if (args.help) {
    process.stdout.write(
      'Usage: node tests/payment-pacts/workload-budget-runner.mjs [--config <path>] [--format markdown|json] [--out <path>] [--check]\n',
    );
    return;
  }

  if (!fs.existsSync(args.config)) {
    throw new BudgetConfigError(`Workload budget config not found: ${args.config}`);
  }
  let parsedConfig;
  try {
    parsedConfig = JSON.parse(fs.readFileSync(args.config, 'utf8'));
  } catch (err) {
    throw new BudgetConfigError(
      `Invalid JSON in workload budget config ${args.config}: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  const policy = validateBudgetPolicy(parsedConfig);
  const measurement = await runPilotWorkloadMeasurement(policy, args.environment);
  const report = evaluateWorkloadBudget(measurement, policy);

  const rendered =
    args.format === 'json'
      ? `${JSON.stringify(report, null, 2)}\n`
      : formatWorkloadReportMarkdown(report);

  if (args.out) {
    fs.mkdirSync(path.dirname(args.out), { recursive: true });
    fs.writeFileSync(args.out, rendered, 'utf8');
  } else {
    process.stdout.write(rendered);
  }

  if (args.check && !report.ok) {
    for (const v of report.violations) {
      process.stderr.write(`BUDGET_VIOLATION [${v.domain}] ${v.metric}: ${v.message}\n`);
    }
    process.exitCode = 1;
  }
}

main().catch((err) => {
  if (err instanceof BudgetConfigError || err instanceof SecretMaterialError) {
    process.stderr.write(`CONFIG_ERROR [${err.code}]: ${err.message}\n`);
    process.exitCode = 2;
    return;
  }
  process.stderr.write(`RUNNER_ERROR: ${err instanceof Error ? err.message : String(err)}\n`);
  process.exitCode = 1;
});
