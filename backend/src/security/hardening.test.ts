import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  validateProductionSecurityConfig,
  ServiceAccessGuard,
  AccessControlError,
  auditSupplyChainPinning,
  verifyArtifactProvenance,
} from './hardening.ts';

describe('Production Access & Supply-Chain Hardening (#515 / PACT-137)', () => {
  it('validates strict production CORS, CSRF, CSP, and wallet-flow script isolation', () => {
    const valid = validateProductionSecurityConfig({
      environment: 'production',
      corsAllowedOrigins: ['https://app.pactum.xyz'],
      corsAllowCredentials: true,
      csrfProtectionEnabled: true,
      cspDirectives: { 'script-src': ["'self'"] },
      walletFlowThirdPartyScripts: [],
    });
    assert.equal(valid.valid, true);

    const insecure = validateProductionSecurityConfig({
      environment: 'production',
      corsAllowedOrigins: ['*', 'http://insecure.example'],
      corsAllowCredentials: true,
      csrfProtectionEnabled: false,
      cspDirectives: { 'script-src': ["'self'", "'unsafe-inline'", "'unsafe-eval'"] },
      walletFlowThirdPartyScripts: ['https://cdn.thirdparty.example/analytics.js'],
    });
    assert.equal(insecure.valid, false);
    assert.ok(insecure.violations.length >= 5);
  });

  it('rejects unauthorized, stale, cross-account, and replayed credentials', () => {
    const guard = new ServiceAccessGuard();
    const now = 1_750_000_000;

    const validPrincipal = {
      subject: 'svc-settlement',
      accountId: 'G_ACCT_1',
      scopes: ['pacts:write'],
      issuedAtSec: now - 10,
      expiresAtSec: now + 300,
      jti: 'jti-unique-1',
    };

    assert.doesNotThrow(() =>
      guard.authorize({
        principal: validPrincipal,
        requiredScope: 'pacts:write',
        resourceAccountId: 'G_ACCT_1',
        nowSec: now,
        singleUse: true,
      }),
    );

    // Replay of single-use jti rejected
    assert.throws(
      () =>
        guard.authorize({
          principal: validPrincipal,
          requiredScope: 'pacts:write',
          resourceAccountId: 'G_ACCT_1',
          nowSec: now,
          singleUse: true,
        }),
      (e: unknown) => e instanceof AccessControlError && e.code === 'REPLAY_DETECTED',
    );

    // Stale credential rejected
    assert.throws(
      () =>
        guard.authorize({
          principal: { ...validPrincipal, jti: 'jti-2', expiresAtSec: now - 1 },
          requiredScope: 'pacts:write',
          resourceAccountId: 'G_ACCT_1',
          nowSec: now,
        }),
      (e: unknown) => e instanceof AccessControlError && e.code === 'STALE_CREDENTIAL',
    );

    // Cross-account access rejected
    assert.throws(
      () =>
        guard.authorize({
          principal: { ...validPrincipal, jti: 'jti-3' },
          requiredScope: 'pacts:write',
          resourceAccountId: 'G_ACCT_OTHER',
          nowSec: now,
        }),
      (e: unknown) => e instanceof AccessControlError && e.code === 'ACCOUNT_MISMATCH',
    );

    // Missing scope rejected
    assert.throws(
      () =>
        guard.authorize({
          principal: { ...validPrincipal, jti: 'jti-4', scopes: ['pacts:read'] },
          requiredScope: 'pacts:write',
          resourceAccountId: 'G_ACCT_1',
          nowSec: now,
        }),
      (e: unknown) => e instanceof AccessControlError && e.code === 'INSUFFICIENT_SCOPE',
    );
  });

  it('audits dependency & action SHA pinning and verifies artifact provenance digest', () => {
    const clean = auditSupplyChainPinning({
      dependencies: { pg: '^8.12.0', zod: '3.23.8' },
      workflowUses: ['actions/checkout@b4ffde65f46336ab88eb53be808477a3936bae11'],
    });
    assert.equal(clean.valid, true);

    const unpinned = auditSupplyChainPinning({
      dependencies: { badpkg: 'latest' },
      workflowUses: ['actions/checkout@v4'],
    });
    assert.equal(unpinned.valid, false);
    assert.equal(unpinned.violations.length, 2);

    const artifact = Buffer.from('pactum-release-artifact-v1');
    const digest = createHash('sha256').update(artifact).digest('hex');
    assert.equal(verifyArtifactProvenance(artifact, digest), true);
    assert.equal(verifyArtifactProvenance(Buffer.from('tampered'), digest), false);
  });
});

