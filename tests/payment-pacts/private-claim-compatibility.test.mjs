import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  ACCESSIBLE_FALLBACK,
  evaluateCompatibility,
  readEvidence,
  validateMeasurement,
} from './private-claim-compatibility.mjs';

const input = readEvidence(new URL('./private-claim-compatibility-input.json', import.meta.url));

describe('PACT-152 private-claim compatibility evidence', () => {
  it('defers activation when target-device evidence or review is missing', () => {
    const report = evaluateCompatibility(input);
    assert.equal(report.decision, 'defer');
    assert.deepEqual(report.missingDevices, ['desktop-chromium', 'ios-safari', 'android-chrome']);
    assert.match(report.reasons.join(' '), /cryptography and privacy review/);
    assert.equal(report.fallback, ACCESSIBLE_FALLBACK);
  });

  it('records resource fields and rejects inconsistent failure rates', () => {
    const reference = input.measurements[0];
    const normalized = validateMeasurement(reference);
    assert.equal(normalized.p95ProvingTimeMs, 3.2);
    assert.equal(normalized.peakMemoryBytes, 1048576);
    assert.equal(normalized.failureRate, 0);
    assert.throws(
      () => validateMeasurement({ ...reference, failureRate: 0.5 }),
      /failureRate must equal failures \/ runs/,
    );
  });

  it('activates only when review, all target captures, and resource criteria pass', () => {
    const measured = input.measurements.map((entry) => ({
      ...entry,
      status: 'measured',
      runs: 20,
      failures: 0,
      failureRate: 0,
      p95ProvingTimeMs: 100,
      peakMemoryBytes: 8 * 1024 * 1024,
    }));
    const report = evaluateCompatibility({
      measurements: measured,
      cryptoPrivacyReviewPassed: true,
    });
    assert.equal(report.decision, 'activate');
    assert.deepEqual(report.missingDevices, []);
    assert.deepEqual(report.resourceViolations, []);
  });

  it('defers when a measured device exceeds a resource criterion', () => {
    const measured = input.measurements.map((entry) => ({
      ...entry,
      status: 'measured',
      runs: 20,
      failures: 0,
      failureRate: 0,
      p95ProvingTimeMs: entry.deviceId === 'ios-safari' ? 6000 : 100,
      peakMemoryBytes: 8 * 1024 * 1024,
    }));
    const report = evaluateCompatibility({
      measurements: measured,
      cryptoPrivacyReviewPassed: true,
    });
    assert.equal(report.decision, 'defer');
    assert.deepEqual(report.resourceViolations, ['ios-safari: proving p95 exceeds criterion']);
  });
});
