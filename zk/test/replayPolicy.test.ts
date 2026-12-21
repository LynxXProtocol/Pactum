/**
 * Strict verification + replay policy tests (PACT-149, issue #468).
 * The Groth16 check is injected so these tests exercise the policy layer
 * (replay, audience, obsolete roots, malformed signals) without circuit
 * artifacts; the pairing check itself is covered by circuit.test.ts.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  BN254_FIELD_MODULUS,
  ReplayGuard,
  proofFingerprint,
  strictSignalError,
  verifyTrustThresholdProofStrict,
  type StrictVerifyRequest,
} from '../src/replayPolicy.ts';

const ROOT = 123456789n;
const CONTEXT = 42n;
const NOW = 1_700_000_000_000;

function request(overrides: Partial<StrictVerifyRequest> = {}): StrictVerifyRequest {
  return {
    proof: { pi_a: ['1', '2'], pi_b: [['3', '4'], ['5', '6']], pi_c: ['7', '8'] } as never,
    publicSignals: ['1', ROOT.toString(), '800', CONTEXT.toString()],
    verificationKey: { protocol: 'groth16', curve: 'bn128', nPublic: 4 },
    minThreshold: 700n,
    expectedContextId: CONTEXT,
    acceptedRoots: [{ root: ROOT, expiresAt: NOW + 60_000 }],
    audience: 'dao-voting',
    replayGuard: new ReplayGuard({ ttlMs: 60_000, now: () => NOW }),
    now: () => NOW,
    verifyFn: async (req) => {
      // Stand-in for the base verifier's semantic + pairing checks.
      const [above, root, threshold, context] = req.publicSignals.map(BigInt);
      if (above !== 1n) return { valid: false, reason: 'not above threshold' };
      if (root !== req.expectedRoot) return { valid: false, reason: 'wrong root' };
      if (threshold < req.minThreshold) return { valid: false, reason: 'threshold too low' };
      if (context !== req.expectedContextId) return { valid: false, reason: 'wrong context' };
      return {
        valid: true,
        signals: { aboveThreshold: above, root, threshold, contextId: context },
      };
    },
    ...overrides,
  };
}

test('accepts a fresh proof against a live root for the right audience', async () => {
  const result = await verifyTrustThresholdProofStrict(request());
  assert.equal(result.valid, true);
});

test('rejects a replayed proof, even for a different audience', async () => {
  const guard = new ReplayGuard({ ttlMs: 60_000, now: () => NOW });
  const first = await verifyTrustThresholdProofStrict(request({ replayGuard: guard }));
  assert.equal(first.valid, true);
  const replay = await verifyTrustThresholdProofStrict(
    request({ replayGuard: guard, audience: 'marketplace' }),
  );
  assert.equal(replay.valid, false);
  assert.match(replay.reason, /replay/);
});

test('a rejected presentation does not burn the proof', async () => {
  const guard = new ReplayGuard({ ttlMs: 60_000, now: () => NOW });
  const wrongContext = await verifyTrustThresholdProofStrict(
    request({ replayGuard: guard, expectedContextId: 99n }),
  );
  assert.equal(wrongContext.valid, false);
  const retry = await verifyTrustThresholdProofStrict(request({ replayGuard: guard }));
  assert.equal(retry.valid, true);
});

test('rejects proofs against obsolete or unknown roots', async () => {
  const obsolete = await verifyTrustThresholdProofStrict(
    request({ acceptedRoots: [{ root: ROOT, expiresAt: NOW - 1 }] }),
  );
  assert.equal(obsolete.valid, false);
  assert.match(obsolete.reason, /obsolete/);

  const unknown = await verifyTrustThresholdProofStrict(
    request({ acceptedRoots: [{ root: 999n, expiresAt: NOW + 60_000 }] }),
  );
  assert.equal(unknown.valid, false);
  assert.match(unknown.reason, /unknown snapshot root/);
});

test('rejects wrong-audience (context) proofs and missing audience', async () => {
  const wrong = await verifyTrustThresholdProofStrict(request({ expectedContextId: 7n }));
  assert.equal(wrong.valid, false);

  const noAudience = await verifyTrustThresholdProofStrict(request({ audience: '' }));
  assert.equal(noAudience.valid, false);
  assert.match(noAudience.reason, /audience/);
});

test('strict signal validation fails closed on malformed signals', () => {
  assert.equal(strictSignalError(['1', '2', '800', '42']), null);
  // Non-canonical encodings.
  assert.match(strictSignalError(['01', '2', '800', '42']) ?? '', /canonical/);
  assert.match(strictSignalError(['0x1', '2', '800', '42']) ?? '', /canonical/);
  assert.match(strictSignalError(['-1', '2', '800', '42']) ?? '', /canonical/);
  // Out of field.
  assert.match(
    strictSignalError(['1', BN254_FIELD_MODULUS.toString(), '800', '42']) ?? '',
    /outside the BN254/,
  );
  // Non-boolean output and out-of-range threshold.
  assert.match(strictSignalError(['2', '2', '800', '42']) ?? '', /boolean/);
  assert.match(strictSignalError(['1', '2', '1001', '42']) ?? '', /score range/);
  // Wrong arity.
  assert.match(strictSignalError(['1', '2']) ?? '', /malformed/);
});

test('malformed signals are rejected before verification', async () => {
  let called = false;
  const result = await verifyTrustThresholdProofStrict(
    request({
      publicSignals: ['1', ROOT.toString(), '999999', CONTEXT.toString()],
      verifyFn: async () => {
        called = true;
        return { valid: false, reason: 'unreachable' };
      },
    }),
  );
  assert.equal(result.valid, false);
  assert.equal(called, false);
});

test('replay guard expires entries after the TTL and caps its size', () => {
  let now = NOW;
  const guard = new ReplayGuard({ ttlMs: 1_000, maxEntries: 2, now: () => now });
  assert.equal(guard.checkAndRecord('a', 'dao'), true);
  assert.equal(guard.checkAndRecord('a', 'dao'), false);
  now += 1_001;
  assert.equal(guard.has('a'), false);
  assert.equal(guard.checkAndRecord('a', 'dao'), true);

  assert.equal(guard.checkAndRecord('b', 'dao'), true);
  // At capacity the guard fails closed instead of evicting a live entry.
  assert.equal(guard.checkAndRecord('c', 'dao'), false);
  assert.equal(guard.size, 2);
  assert.equal(guard.has('a'), true);
});

test('fingerprints are stable and proof-specific', async () => {
  const a = await proofFingerprint({ pi_a: ['1'] }, ['1', '2']);
  const b = await proofFingerprint({ pi_a: ['1'] }, ['1', '2']);
  const c = await proofFingerprint({ pi_a: ['2'] }, ['1', '2']);
  assert.equal(a, b);
  assert.notEqual(a, c);
  // Key order in the proof object does not change the fingerprint.
  const reordered = await proofFingerprint({ pi_b: ['3'], pi_a: ['1'] }, ['1', '2']);
  const ordered = await proofFingerprint({ pi_a: ['1'], pi_b: ['3'] }, ['1', '2']);
  assert.equal(reordered, ordered);
  assert.match(a, /^[0-9a-f]{64}$/);
});
