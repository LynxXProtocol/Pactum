/* eslint-disable */
const autocannon = require('autocannon');

// Measured Pilot Workload Limits (PACT-140 / #464; replaces unverified 10,000 req/s claim):
// Default pilot SLO targets 25 req/s sustained read with P95 <= 25ms and P99 <= 50ms
// (overridable via LOAD_TEST_* env vars). See tests/payment-pacts/workload-budget.config.json.
const address = process.env.LOAD_TEST_ADDRESS || `G${'A'.repeat(55)}`;
const target = process.env.LOAD_TEST_URL || `http://127.0.0.1:3000/reputation/${address}`;
const pilotMinRps = Number(process.env.LOAD_TEST_MIN_RPS || 25);
const pilotMaxP99Ms = Number(process.env.LOAD_TEST_MAX_P99_MS || 50);

async function main() {
  await fetch(target); // warm the cache before measuring the hot path
  const result = await autocannon({
    url: target,
    duration: Number(process.env.LOAD_TEST_DURATION_SECONDS || 30),
    connections: Number(process.env.LOAD_TEST_CONNECTIONS || 10),
    pipelining: Number(process.env.LOAD_TEST_PIPELINING || 1),
    overallRate: Number(process.env.LOAD_TEST_OVERALL_RATE || pilotMinRps),
  });
  console.log(autocannon.printResult(result));
  if (result.latency.p99 >= pilotMaxP99Ms || result.requests.average < pilotMinRps) {
    throw new Error(
      `Pilot SLO failed: ${result.requests.average} req/s (min ${pilotMinRps}), ` +
        `P99 ${result.latency.p99}ms (max ${pilotMaxP99Ms}ms)`,
    );
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
