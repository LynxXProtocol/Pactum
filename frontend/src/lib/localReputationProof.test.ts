import { describe, expect, it } from 'vitest';

import {
  LOCAL_PROOF_CONSENT_DISCLOSURE,
  LOCAL_PROOF_ERROR_GUIDANCE,
  grantLocalProofConsent,
  isLocalProofError,
  proveTrustThresholdLocally,
} from './localReputationProof';

// A syntactically valid synthetic address (all-zero ed25519 key); never a real account.
const ADDRESS = 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF';

async function failureCode(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    expect(isLocalProofError(error)).toBe(true);
    return (error as { code: string }).code;
  }
  throw new Error('expected the proof request to fail');
}

describe('proveTrustThresholdLocally', () => {
  it('refuses to start without explicit consent', async () => {
    const code = await failureCode(
      proveTrustThresholdLocally({
        address: ADDRESS,
        threshold: 800,
        contextId: 1n,
        consent: null,
      }),
    );
    expect(code).toBe('CONSENT_REQUIRED');
  });

  it('fails clearly on a runtime without Web Workers', async () => {
    // Vitest runs in Node, which has no `Worker` global: the unsupported-device path.
    const code = await failureCode(
      proveTrustThresholdLocally({
        address: ADDRESS,
        threshold: 800,
        contextId: 1n,
        consent: grantLocalProofConsent({ threshold: 800, contextId: 1n }),
      }),
    );
    expect(code).toBe('UNSUPPORTED_DEVICE');
  });

  it('has guidance for every failure code and a disclosure that promises no upload', () => {
    expect(Object.values(LOCAL_PROOF_ERROR_GUIDANCE).every((text) => text.length > 0)).toBe(true);
    expect(LOCAL_PROOF_CONSENT_DISCLOSURE).toMatch(/nothing about your account is uploaded/);
    expect(LOCAL_PROOF_CONSENT_DISCLOSURE).toMatch(/cancel/);
  });
});
