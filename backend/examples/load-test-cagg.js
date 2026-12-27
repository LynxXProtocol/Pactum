/* global __ENV */
import http from 'k6/http';
import { check, sleep } from 'k6';

// Measured Pilot Workload Limits (PACT-140 / #464; replaces unverified 10k req/s claim):
// See tests/payment-pacts/workload-budget.config.json
// Pilot targets: 25 req/s sustained read, 50 req/s burst probe, P95 < 25 ms, P99 < 50 ms
// Rate limiter sheds excess traffic with HTTP 429 + Retry-After (100 req/min/IP standard).

const PILOT_SUSTAINED_VUS = Number(__ENV.PILOT_SUSTAINED_VUS || 25);
const PILOT_BURST_VUS = Number(__ENV.PILOT_BURST_VUS || 50);

export const options = {
  stages: [
    { duration: '30s', target: PILOT_SUSTAINED_VUS }, // Ramp up to sustained pilot load
    { duration: '1m', target: PILOT_SUSTAINED_VUS }, // Sustain pilot load
    { duration: '30s', target: PILOT_BURST_VUS }, // Burst probe within pilot envelope
    { duration: '1m', target: PILOT_BURST_VUS }, // Sustain burst probe
    { duration: '30s', target: 0 }, // Ramp down to 0
  ],
  thresholds: {
    http_req_duration: ['p(95)<25', 'p(99)<50'], // Measured pilot read latency budgets
    http_req_failed: ['rate<0.01'],
  },
};

const BASE_URL = __ENV.API_URL || 'http://localhost:3000';
// Sample test addresses
const testAddresses = [
  'GDBQZQGZXZ4RXYU3F3E5Z5Z5Z5Z5Z5Z5Z5Z5Z5Z5Z5Z5Z5Z5Z5Z5Z5Z5',
  'GABQZQGZXZ4RXYU3F3E5Z5Z5Z5Z5Z5Z5Z5Z5Z5Z5Z5Z5Z5Z5Z5Z5Z5Z5',
  'GCBQZQGZXZ4RXYU3F3E5Z5Z5Z5Z5Z5Z5Z5Z5Z5Z5Z5Z5Z5Z5Z5Z5Z5Z5',
];

export default function () {
  const address = testAddresses[Math.floor(Math.random() * testAddresses.length)];

  const responses = http.batch([
    ['GET', `${BASE_URL}/reputation/${address}`],
    ['GET', `${BASE_URL}/reputation/${address}/history?days=30`],
  ]);

  check(responses[0], {
    'status is 200 (reputation)': (r) => r.status === 200,
  });

  check(responses[1], {
    'status is 200 (history)': (r) => r.status === 200,
  });

  sleep(1);
}
