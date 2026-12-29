#!/usr/bin/env node
/**
 * PACT-152 private-claim compatibility and resource evidence.
 *
 * This is deliberately an evidence evaluator, not a performance promise.  It
 * accepts measurements captured by a device harness, validates their shape,
 * and decides whether the feature may be activated.  The committed report uses
 * a CI reference measurement only; target-device measurements are explicitly
 * marked missing, so the result remains deferred.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const COMPATIBILITY_SCHEMA = 'pact-152.private-claim-compatibility.v1';

export const DEFAULT_CRITERIA = Object.freeze({
  maxP95ProvingTimeMs: 5_000,
  maxPeakMemoryBytes: 128 * 1024 * 1024,
  maxFailureRate: 0.05,
});

export const TARGET_DEVICES = Object.freeze([
  {
    id: 'desktop-chromium',
    label: 'Desktop Chromium (module Worker + WebAssembly)',
    requiredFeatures: ['Worker', 'WebAssembly', 'BigInt', 'SubtleCrypto', 'fetch'],
  },
  {
    id: 'ios-safari',
    label: 'iOS Safari (module Worker + WebAssembly)',
    requiredFeatures: ['Worker', 'WebAssembly', 'BigInt', 'SubtleCrypto', 'fetch'],
  },
  {
    id: 'android-chrome',
    label: 'Android Chrome (module Worker + WebAssembly)',
    requiredFeatures: ['Worker', 'WebAssembly', 'BigInt', 'SubtleCrypto', 'fetch'],
  },
]);

export const ACCESSIBLE_FALLBACK =
  'Keep private-claim presentation disabled, explain that no proof was generated, and leave the existing payment, commitment, delivery, and ordinary reputation flows available. Never describe the fallback as satisfying the private claim.';

function fail(message) {
  throw new Error(`INVALID_PRIVATE_CLAIM_EVIDENCE: ${message}`);
}

function finite(value, label, { min = 0, max = Infinity } = {}) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
    fail(`${label} must be a finite number between ${min} and ${max}`);
  }
  return value;
}

function nonEmptyString(value, label) {
  if (typeof value !== 'string' || value.trim() === '') fail(`${label} must be non-empty`);
  return value;
}

export function validateMeasurement(raw) {
  if (!raw || typeof raw !== 'object') fail('measurement must be an object');
  const measurement = raw;
  const status = measurement.status ?? 'measured';
  if (!['measured', 'not-measured'].includes(status)) fail('status must be measured or not-measured');
  const runs = Math.trunc(finite(measurement.runs, 'runs', { min: status === 'measured' ? 1 : 0 }));
  const failures = Math.trunc(finite(measurement.failures, 'failures', { min: 0, max: runs }));
  const failureRate = finite(measurement.failureRate, 'failureRate', { min: 0, max: 1 });
  if (runs === 0 && (failures !== 0 || failureRate !== 0)) {
    fail('not-measured entries must have zero runs, failures, and failureRate');
  }
  if (runs > 0 && Math.abs(failureRate - failures / runs) > 1e-9) {
    fail('failureRate must equal failures / runs');
  }
  const source = nonEmptyString(measurement.evidenceSource, 'evidenceSource');
  if (status === 'measured') {
    finite(measurement.p95ProvingTimeMs, 'p95ProvingTimeMs', { min: 0 });
    finite(measurement.peakMemoryBytes, 'peakMemoryBytes', { min: 0 });
  }
  return {
    deviceId: nonEmptyString(measurement.deviceId, 'deviceId'),
    platform: nonEmptyString(measurement.platform, 'platform'),
    browser: nonEmptyString(measurement.browser, 'browser'),
    status,
    runs,
    failures,
    failureRate,
    p95ProvingTimeMs: status === 'measured' ? measurement.p95ProvingTimeMs : null,
    peakMemoryBytes: status === 'measured' ? measurement.peakMemoryBytes : null,
    evidenceSource: source,
    capturedAt: measurement.capturedAt ?? null,
    notes: measurement.notes ?? '',
  };
}

export function evaluateCompatibility({
  measurements,
  cryptoPrivacyReviewPassed = false,
  criteria = DEFAULT_CRITERIA,
  targetDevices = TARGET_DEVICES,
} = {}) {
  if (!Array.isArray(measurements)) fail('measurements must be an array');
  const normalized = measurements.map(validateMeasurement);
  const targetIds = targetDevices.map((device) => device.id);
  const byDevice = new Map(normalized.map((measurement) => [measurement.deviceId, measurement]));
  const missingDevices = targetIds.filter((id) => !byDevice.has(id) || byDevice.get(id).status !== 'measured');
  const resourceViolations = normalized.flatMap((measurement) => {
    if (measurement.status !== 'measured') return [];
    const violations = [];
    if (measurement.p95ProvingTimeMs > criteria.maxP95ProvingTimeMs) violations.push(`${measurement.deviceId}: proving p95 exceeds criterion`);
    if (measurement.peakMemoryBytes > criteria.maxPeakMemoryBytes) violations.push(`${measurement.deviceId}: peak memory exceeds criterion`);
    if (measurement.failureRate > criteria.maxFailureRate) violations.push(`${measurement.deviceId}: failure rate exceeds criterion`);
    return violations;
  });
  const reasons = [];
  if (!cryptoPrivacyReviewPassed) reasons.push('independent cryptography and privacy review is not recorded');
  if (missingDevices.length) reasons.push(`target-device evidence is missing or incomplete: ${missingDevices.join(', ')}`);
  reasons.push(...resourceViolations);
  return {
    schema: COMPATIBILITY_SCHEMA,
    decision: reasons.length === 0 ? 'activate' : 'defer',
    activationCriteria: {
      cryptoPrivacyReviewPassed: true,
      allTargetDevicesMeasured: true,
      maxP95ProvingTimeMs: criteria.maxP95ProvingTimeMs,
      maxPeakMemoryBytes: criteria.maxPeakMemoryBytes,
      maxFailureRate: criteria.maxFailureRate,
    },
    targetDevices,
    measurements: normalized,
    missingDevices,
    resourceViolations,
    reasons,
    fallback: ACCESSIBLE_FALLBACK,
  };
}

export function readEvidence(filePath) {
  return JSON.parse(fs.readFileSync(filePath, 'utf8'));
}

export function writeReport({ inputPath, outputPath }) {
  const input = readEvidence(inputPath);
  const report = evaluateCompatibility(input);
  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  fs.writeFileSync(outputPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  return report;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const root = path.dirname(fileURLToPath(import.meta.url));
  const inputPath = path.resolve(process.argv[2] ?? path.join(root, 'private-claim-compatibility-input.json'));
  const outputPath = path.resolve(process.argv[3] ?? path.join(root, 'artifacts/private-claim-compatibility.json'));
  const report = writeReport({ inputPath, outputPath });
  process.stdout.write(`Private-claim compatibility: ${report.decision}\n`);
  process.stdout.write(`Report: ${outputPath}\n`);
  if (report.decision !== 'activate') process.exitCode = 1;
}
