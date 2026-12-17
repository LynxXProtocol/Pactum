#!/usr/bin/env node
/**
 * Payment Pacts pilot cost/capacity model.
 *
 * Reads measured benchmark evidence (JSON) and produces a deterministic
 * cost + capacity report. Intended for operator review and CI-style checks.
 *
 * Usage:
 *   node deploy/payment-pacts/cost-model.mjs --config deploy/payment-pacts/benchmark-evidence.sample.json
 *   node deploy/payment-pacts/cost-model.mjs --config ... --format json --out report.json
 *   node deploy/payment-pacts/cost-model.mjs --config ... --check-caps
 *
 * Exit codes:
 *   0 success (and caps within limits when --check-caps)
 *   2 invalid/misconfigured input
 *   3 cap exceeded (when --check-caps)
 */
import fs from 'node:fs';
import path from 'node:path';

function parseArgs(argv) {
  const args = { format: 'markdown', checkCaps: false };
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--config') args.config = argv[++i];
    else if (a === '--out') args.out = argv[++i];
    else if (a === '--format') args.format = argv[++i];
    else if (a === '--check-caps') args.checkCaps = true;
    else if (a === '--help' || a === '-h') args.help = true;
    else throw new Error(`Unknown argument: ${a}`);
  }
  return args;
}

function usage() {
  return `Usage: node deploy/payment-pacts/cost-model.mjs --config <benchmark.json> [--format markdown|json] [--out <file>] [--check-caps]`;
}

function isNum(v) {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0;
}

function req(obj, keyPath) {
  const parts = keyPath.split('.');
  let cur = obj;
  for (const p of parts) {
    if (cur == null || typeof cur !== 'object' || !(p in cur)) {
      throw new Error(`Missing required field: ${keyPath}`);
    }
    cur = cur[p];
  }
  return cur;
}

function reqNum(obj, keyPath) {
  const v = req(obj, keyPath);
  if (!isNum(v)) throw new Error(`Field must be a non-negative number: ${keyPath}`);
  return v;
}

function round(n, digits = 6) {
  const f = 10 ** digits;
  return Math.round(n * f) / f;
}

function loadConfig(configPath) {
  const resolved = path.resolve(configPath);
  if (!fs.existsSync(resolved)) {
    throw new Error(`Config file not found: ${resolved}`);
  }
  let raw;
  try {
    raw = fs.readFileSync(resolved, 'utf8');
  } catch (e) {
    throw new Error(`Config file not readable: ${resolved} (${e.message})`);
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (e) {
    throw new Error(`Config file is not valid JSON: ${resolved} (${e.message})`);
  }
  validateConfig(parsed);
  return { parsed, resolved };
}

function validateConfig(c) {
  const requiredNum = [
    'windowDays',
    'pilotVolume.activePacts',
    'pilotVolume.commitmentsCreated',
    'pilotVolume.attestations',
    'pilotVolume.disputes',
    'pilotVolume.reminderNotifications',
    'pilotVolume.ttlBumpTransactions',
    'measured.soroban.avgFeeStroopsPerTx',
    'measured.soroban.avgLedgerCloseSeconds',
    'measured.soroban.p95FeeStroopsPerTx',
    'measured.storage.postgresRowBytes.commitment_outcome',
    'measured.storage.postgresRowBytes.reputation_snapshot_daily',
    'measured.storage.postgresRowBytes.reputation_timeseries',
    'measured.storage.postgresRowBytes.event_log',
    'measured.storage.redisBytesPerReputationKey',
    'measured.storage.redisBytesPerActivePactState',
    'measured.reminders.avgDeliveryAttempts',
    'measured.reminders.providerCostUsdPerNotification',
    'measured.reminders.inAppChannelCostUsdPerNotification',
    'measured.operations.indexerCpuVcpu',
    'measured.operations.apiCpuVcpu',
    'measured.operations.postgresStorageGbMonth',
    'measured.operations.redisStorageGbMonth',
    'pricing.xlmUsd',
    'pricing.stroopsPerXlm',
    'pricing.infraUsdPerMonth.api',
    'pricing.infraUsdPerMonth.indexer',
    'pricing.infraUsdPerMonth.postgres',
    'pricing.infraUsdPerMonth.redis',
    'pricing.infraUsdPerMonth.monitoring',
    'caps.maxSponsoredTxPerDay',
    'caps.maxSponsoredTxPerMonth',
    'caps.maxSponsoredStroopsPerMonth',
    'caps.maxReminderNotificationsPerMonth',
    'caps.maxActivePacts',
    'caps.maxStorageGb',
  ];
  for (const k of requiredNum) reqNum(c, k);
  if (reqNum(c, 'windowDays') === 0) throw new Error('windowDays must be greater than 0');
  if (reqNum(c, 'pricing.stroopsPerXlm') === 0) throw new Error('pricing.stroopsPerXlm must be greater than 0');
  if (reqNum(c, 'measured.soroban.avgLedgerCloseSeconds') === 0) {
    throw new Error('measured.soroban.avgLedgerCloseSeconds must be greater than 0');
  }
}

function compute(c) {
  const v = c.pilotVolume;
  const m = c.measured;
  const p = c.pricing;
  const caps = c.caps;

  const sponsoredTxPerWindow = v.commitmentsCreated + v.attestations + v.disputes + v.ttlBumpTransactions;
  const days = c.windowDays;
  const sponsoredTxPerDay = sponsoredTxPerWindow / days;
  const sponsoredTxPerMonth = sponsoredTxPerDay * 30;
  const avgFeeStroops = m.soroban.avgFeeStroopsPerTx;
  const p95FeeStroops = m.soroban.p95FeeStroopsPerTx;
  const sponsoredStroopsPerMonth = sponsoredTxPerMonth * avgFeeStroops;
  const sponsoredStroopsPerMonthP95 = sponsoredTxPerMonth * p95FeeStroops;
  const sponsoredXlmPerMonth = sponsoredStroopsPerMonth / p.stroopsPerXlm;
  const sponsoredXlmPerMonthP95 = sponsoredStroopsPerMonthP95 / p.stroopsPerXlm;
  const sponsoredUsdPerMonth = sponsoredXlmPerMonth * p.xlmUsd;
  const sponsoredUsdPerMonthP95 = sponsoredXlmPerMonthP95 * p.xlmUsd;

  // Storage: measured row bytes * row counts for the pilot window, prorated to month.
  // We model rows created by the pilot volume in one window.
  const rows = {
    commitment_outcome: v.commitmentsCreated, // one row per commitment
    reputation_timeseries: v.commitmentsCreated + v.attestations + v.disputes, // event-driven points
    reputation_snapshot_daily: v.activePacts, // one snapshot/day/pact upper bound approximation
    event_log: v.commitmentsCreated + v.attestations + v.disputes + v.ttlBumpTransactions,
  };
  const rowBytes = m.storage.postgresRowBytes;
  const postgresBytesPerWindow =
    rows.commitment_outcome * rowBytes.commitment_outcome +
    rows.reputation_timeseries * rowBytes.reputation_timeseries +
    rows.reputation_snapshot_daily * rowBytes.reputation_snapshot_daily +
    rows.event_log * rowBytes.event_log;
  const postgresGbPerMonth = (postgresBytesPerWindow / days) * 30 / (1024 ** 3);
  // Redis is sized as a working set (not cumulative).
  const redisBytesWorkingSet =
    v.activePacts * m.storage.redisBytesPerActivePactState +
    v.activePacts * m.storage.redisBytesPerReputationKey;
  const redisGbWorkingSet = redisBytesWorkingSet / (1024 ** 3);

  const remindersPerMonth = (v.reminderNotifications / days) * 30;
  const reminderDeliveryAttemptsPerMonth = remindersPerMonth * m.reminders.avgDeliveryAttempts;
  const reminderUsdPerMonth =
    remindersPerMonth * m.reminders.providerCostUsdPerNotification +
    reminderDeliveryAttemptsPerMonth * m.reminders.inAppChannelCostUsdPerNotification;

  const infraUsdPerMonth = Object.values(p.infraUsdPerMonth).reduce((a, b) => a + b, 0);
  const totalUsdPerMonth = sponsoredUsdPerMonth + reminderUsdPerMonth + infraUsdPerMonth;
  const totalUsdPerMonthP95 = sponsoredUsdPerMonthP95 + reminderUsdPerMonth + infraUsdPerMonth;

  // Capacity model.
  const txPerActivePactPerMonth = v.activePacts > 0 ? sponsoredTxPerMonth / v.activePacts : 0;
  const remindersPerActivePactPerMonth = v.activePacts > 0 ? remindersPerMonth / v.activePacts : 0;
  const maxActivePactsByTxCap = txPerActivePactPerMonth > 0 ? Math.floor(caps.maxSponsoredTxPerMonth / txPerActivePactPerMonth) : Infinity;
  const maxActivePactsByReminderCap = remindersPerActivePactPerMonth > 0 ? Math.floor(caps.maxReminderNotificationsPerMonth / remindersPerActivePactPerMonth) : Infinity;
  const maxActivePactsByStorageCap = caps.maxActivePacts; // explicit cap; storage GB cap checked separately
  const maxActivePactsSustainable = Math.max(0, Math.min(maxActivePactsByTxCap, maxActivePactsByReminderCap, maxActivePactsByStorageCap));

  const headroom = {
    txPerDay: caps.maxSponsoredTxPerDay - sponsoredTxPerDay,
    txPerMonth: caps.maxSponsoredTxPerMonth - sponsoredTxPerMonth,
    stroopsPerMonth: caps.maxSponsoredStroopsPerMonth - sponsoredStroopsPerMonth,
    remindersPerMonth: caps.maxReminderNotificationsPerMonth - remindersPerMonth,
    activePacts: caps.maxActivePacts - v.activePacts,
    storageGb: caps.maxStorageGb - m.operations.postgresStorageGbMonth, // working allocation assumption
  };

  const capChecks = [
    { name: 'maxSponsoredTxPerDay', observed: sponsoredTxPerDay, limit: caps.maxSponsoredTxPerDay, ok: sponsoredTxPerDay <= caps.maxSponsoredTxPerDay },
    { name: 'maxSponsoredTxPerMonth', observed: sponsoredTxPerMonth, limit: caps.maxSponsoredTxPerMonth, ok: sponsoredTxPerMonth <= caps.maxSponsoredTxPerMonth },
    { name: 'maxSponsoredStroopsPerMonth', observed: sponsoredStroopsPerMonth, limit: caps.maxSponsoredStroopsPerMonth, ok: sponsoredStroopsPerMonth <= caps.maxSponsoredStroopsPerMonth },
    { name: 'maxReminderNotificationsPerMonth', observed: remindersPerMonth, limit: caps.maxReminderNotificationsPerMonth, ok: remindersPerMonth <= caps.maxReminderNotificationsPerMonth },
    { name: 'maxActivePacts', observed: v.activePacts, limit: caps.maxActivePacts, ok: v.activePacts <= caps.maxActivePacts },
    { name: 'maxStorageGb (postgres allocation)', observed: m.operations.postgresStorageGbMonth, limit: caps.maxStorageGb, ok: m.operations.postgresStorageGbMonth <= caps.maxStorageGb },
  ];

  return {
    meta: {
      version: c.version || 'unknown',
      capturedAt: c.capturedAt || null,
      source: c.source || null,
      windowDays: c.windowDays,
      configPath: undefined,
    },
    observed: {
      sponsoredTxPerWindow,
      sponsoredTxPerDay: round(sponsoredTxPerDay, 3),
      sponsoredTxPerMonth: round(sponsoredTxPerMonth, 3),
      remindersPerMonth: round(remindersPerMonth, 3),
      reminderDeliveryAttemptsPerMonth: round(reminderDeliveryAttemptsPerMonth, 3),
      postgresGrowthGbPerMonth: round(postgresGbPerMonth, 6),
      redisWorkingSetGb: round(redisGbWorkingSet, 6),
    },
    costsUsdPerMonth: {
      sponsorshipAvg: round(sponsoredUsdPerMonth, 4),
      sponsorshipP95: round(sponsoredUsdPerMonthP95, 4),
      reminders: round(reminderUsdPerMonth, 4),
      infrastructure: round(infraUsdPerMonth, 4),
      totalAvg: round(totalUsdPerMonth, 4),
      totalP95: round(totalUsdPerMonthP95, 4),
    },
    costsOnChainPerMonth: {
      avgFeeStroopsPerTx: avgFeeStroops,
      p95FeeStroopsPerTx: p95FeeStroops,
      sponsoredStroopsAvg: round(sponsoredStroopsPerMonth, 0),
      sponsoredStroopsP95: round(sponsoredStroopsPerMonthP95, 0),
      sponsoredXlmAvg: round(sponsoredXlmPerMonth, 6),
      sponsoredXlmP95: round(sponsoredXlmPerMonthP95, 6),
      xlmUsd: p.xlmUsd,
    },
    capacity: {
      txPerActivePactPerMonth: round(txPerActivePactPerMonth, 4),
      remindersPerActivePactPerMonth: round(remindersPerActivePactPerMonth, 4),
      maxActivePactsByTxCap: Number.isFinite(maxActivePactsByTxCap) ? maxActivePactsByTxCap : null,
      maxActivePactsByReminderCap: Number.isFinite(maxActivePactsByReminderCap) ? maxActivePactsByReminderCap : null,
      maxActivePactsByConfiguredCap: caps.maxActivePacts,
      maxActivePactsSustainable,
      headroom: {
        txPerDay: round(headroom.txPerDay, 3),
        txPerMonth: round(headroom.txPerMonth, 3),
        stroopsPerMonth: round(headroom.stroopsPerMonth, 0),
        remindersPerMonth: round(headroom.remindersPerMonth, 3),
        activePacts: round(headroom.activePacts, 0),
        storageGb: round(headroom.storageGb, 3),
      },
    },
    capChecks,
    assumptions: [
      'Soroban fee cost uses measured average fee-per-transaction from benchmark evidence; P95 is reported separately.',
      'Sponsored transaction count = commitmentsCreated + attestations + disputes + ttlBumpTransactions.',
      'Reminder delivery is modeled as in-app notifications with provider cost 0 unless configured.',
      'Postgres growth is modeled from measured row-size samples and pilot row counts; Redis is modeled as a working set.',
      'Infrastructure USD/month is an operator-supplied allocation for the pilot deployment profile.',
      'Caps are enforced as operator spending/capacity limits; exceeding a cap requires operator action (raise cap, reduce volume, or disable sponsorship).',
    ],
  };
}

function renderMarkdown(report) {
  const lines = [];
  lines.push('# Payment Pacts pilot cost and capacity report');
  lines.push('');
  lines.push(`- Evidence version: \`${report.meta.version}\``);
  lines.push(`- Captured at: \`${report.meta.capturedAt ?? 'n/a'}\``);
  lines.push(`- Source: \`${report.meta.source ?? 'n/a'}\``);
  lines.push(`- Window: \`${report.meta.windowDays} days\``);
  lines.push('');
  lines.push('## Observed volume (from benchmark evidence)');
  lines.push('');
  lines.push(`| Metric | Value |`);
  lines.push(`| --- | ---: |`);
  lines.push(`| Sponsored tx / window | ${report.observed.sponsoredTxPerWindow} |`);
  lines.push(`| Sponsored tx / day | ${report.observed.sponsoredTxPerDay} |`);
  lines.push(`| Sponsored tx / month (30d) | ${report.observed.sponsoredTxPerMonth} |`);
  lines.push(`| Reminder notifications / month | ${report.observed.remindersPerMonth} |`);
  lines.push(`| Reminder delivery attempts / month | ${report.observed.reminderDeliveryAttemptsPerMonth} |`);
  lines.push(`| Postgres growth / month | ${report.observed.postgresGrowthGbPerMonth} GB |`);
  lines.push(`| Redis working set | ${report.observed.redisWorkingSetGb} GB |`);
  lines.push('');
  lines.push('## Estimated monthly cost');
  lines.push('');
  lines.push(`| Cost | USD/month |`);
  lines.push(`| --- | ---: |`);
  lines.push(`| Soroban sponsorship (avg fee) | ${report.costsUsdPerMonth.sponsorshipAvg} |`);
  lines.push(`| Soroban sponsorship (p95 fee) | ${report.costsUsdPerMonth.sponsorshipP95} |`);
  lines.push(`| Reminders | ${report.costsUsdPerMonth.reminders} |`);
  lines.push(`| Infrastructure allocation | ${report.costsUsdPerMonth.infrastructure} |`);
  lines.push(`| **Total (avg)** | **${report.costsUsdPerMonth.totalAvg}** |`);
  lines.push(`| **Total (p95)** | **${report.costsUsdPerMonth.totalP95}** |`);
  lines.push('');
  lines.push('On-chain detail: ' +
    `${report.costsOnChainPerMonth.sponsoredXlmAvg} XLM avg / ${report.costsOnChainPerMonth.sponsoredXlmP95} XLM p95 ` +
    `(${report.costsOnChainPerMonth.sponsoredStroopsAvg} / ${report.costsOnChainPerMonth.sponsoredStroopsP95} stroops) at ${report.costsOnChainPerMonth.xlmUsd} USD/XLM.`);
  lines.push('');
  lines.push('## Capacity limits');
  lines.push('');
  lines.push(`| Limit | Value |`);
  lines.push(`| --- | ---: |`);
  lines.push(`| Tx / active pact / month | ${report.capacity.txPerActivePactPerMonth} |`);
  lines.push(`| Reminders / active pact / month | ${report.capacity.remindersPerActivePactPerMonth} |`);
  lines.push(`| Max active pacts (tx cap) | ${report.capacity.maxActivePactsByTxCap ?? 'n/a'} |`);
  lines.push(`| Max active pacts (reminder cap) | ${report.capacity.maxActivePactsByReminderCap ?? 'n/a'} |`);
  lines.push(`| Max active pacts (configured cap) | ${report.capacity.maxActivePactsByConfiguredCap} |`);
  lines.push(`| **Max active pacts (sustainable)** | **${report.capacity.maxActivePactsSustainable}** |`);
  lines.push('');
  lines.push('## Cap checks');
  lines.push('');
  lines.push(`| Cap | Observed | Limit | Status |`);
  lines.push(`| --- | ---: | ---: | --- |`);
  for (const c of report.capChecks) {
    lines.push(`| ${c.name} | ${round(c.observed, 3)} | ${round(c.limit, 3)} | ${c.ok ? 'OK' : 'EXCEEDED'} |`);
  }
  lines.push('');
  lines.push('## Assumptions');
  lines.push('');
  for (const a of report.assumptions) lines.push(`- ${a}`);
  lines.push('');
  return lines.join('\n');
}

function main() {
  let args;
  try {
    args = parseArgs(process.argv);
  } catch (e) {
    console.error(`Error: ${e.message}`);
    console.error(usage());
    process.exit(2);
  }
  if (args.help || !args.config) {
    console.log(usage());
    process.exit(args.help ? 0 : 2);
  }
  if (!['markdown', 'json'].includes(args.format)) {
    console.error(`Error: --format must be markdown or json`);
    process.exit(2);
  }

  let loaded;
  try {
    loaded = loadConfig(args.config);
  } catch (e) {
    console.error(`Configuration error: ${e.message}`);
    console.error('Fix the benchmark evidence file path/shape and rerun. See deploy/payment-pacts/README.md.');
    process.exit(2);
  }

  const report = compute(loaded.parsed);
  report.meta.configPath = loaded.resolved;
  report.meta.generatedAt = new Date().toISOString();

  const outText = args.format === 'json' ? JSON.stringify(report, null, 2) + '\n' : renderMarkdown(report);
  if (args.out) {
    fs.writeFileSync(path.resolve(args.out), outText, 'utf8');
    console.error(`Wrote ${args.format} report to ${path.resolve(args.out)}`);
  } else {
    process.stdout.write(outText);
  }

  const failed = report.capChecks.filter((c) => !c.ok);
  if (args.checkCaps && failed.length > 0) {
    console.error(`Cap check failed: ${failed.map((c) => c.name).join(', ')}`);
    process.exit(3);
  }
}

main();
